import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
import { WA2_APP_VERSION, WA2_BUILD_NUMBER, type ResourceRootInfo } from '@wa2port/platform';
import {
  getSpikeEnvironment,
  runAudioWorkletSpike,
  runModuleWorkerSpike,
  runRangeFetchSpikes,
  runWebGl2LutSpike,
  type SpikeCheckResult,
  type SpikeRunSummary,
} from './run-spikes.js';

declare global {
  interface Window {
    __wa2SpikeRerun?: () => Promise<SpikeRunSummary>;
    __wa2SpikeLastResult?: SpikeRunSummary;
  }
}

const INITIAL_ROWS: readonly SpikeCheckResult[] = [
  { id: 'module_worker', label: 'ES Module Worker', status: 'RUNNING', gating: true, durationMs: 0, detail: 'Running…' },
  {
    id: 'range_fetch',
    label: 'Main-Thread Range Proxy → Worker',
    status: 'RUNNING',
    gating: true,
    durationMs: 0,
    detail: 'Running…',
  },
  { id: 'audio_worklet', label: 'AudioWorklet', status: 'RUNNING', gating: true, durationMs: 0, detail: 'Running…' },
  { id: 'webgl2_lut', label: 'WebGL2 + 256×1 LUT', status: 'RUNNING', gating: true, durationMs: 0, detail: 'Running…' },
  {
    id: 'worker_direct_fetch',
    label: 'Worker Direct Fetch (Info)',
    status: 'RUNNING',
    gating: false,
    durationMs: 0,
    detail: 'Probing (non-gating)…',
  },
];

export function SpikePage() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const selectedFileRef = useRef<File | null>(null);
  const [rows, setRows] = useState<readonly SpikeCheckResult[]>(INITIAL_ROWS);
  const [running, setRunning] = useState(true);
  const [resourceRoot, setResourceRoot] = useState<ResourceRootInfo | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);

  const executeAll = useCallback(async (fileOverride: File | null): Promise<SpikeRunSummary> => {
    setRunning(true);
    setRows(INITIAL_ROWS);

    const webgl = runWebGl2LutSpike(canvasRef.current);
    setRows((prev) => prev.map((r) => (r.id === 'webgl2_lut' ? webgl : r)));

    const [workerRes, rangeRes, workletRes] = await Promise.all([
      runModuleWorkerSpike(),
      runRangeFetchSpikes(fileOverride),
      runAudioWorkletSpike(),
    ]);

    const finalRows: readonly SpikeCheckResult[] = [
      workerRes,
      rangeRes.gatingResult,
      workletRes,
      webgl,
      rangeRes.directInfoResult,
    ];
    const gatingRows = finalRows.filter((r) => r.gating);
    const gatingPassed = gatingRows.filter((r) => r.status === 'PASS').length;
    const summary: SpikeRunSummary = {
      rows: finalRows,
      gatingPassed,
      gatingTotal: gatingRows.length,
      allGatingPassed: gatingPassed === gatingRows.length,
      resourceRoot: rangeRes.resourceRoot,
    };

    window.__wa2SpikeLastResult = summary;
    setResourceRoot(rangeRes.resourceRoot);
    setRows(finalRows);
    setRunning(false);
    return summary;
  }, []);

  useEffect(() => {
    window.__wa2SpikeRerun = () => executeAll(selectedFileRef.current);
    void executeAll(null);
    return () => {
      delete window.__wa2SpikeRerun;
    };
  }, [executeAll]);

  const handleFileChange = (ev: ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0] ?? null;
    selectedFileRef.current = file;
    setSelectedFile(file);
    if (file) {
      void executeAll(file);
    }
  };

  const env = getSpikeEnvironment(resourceRoot);
  const gatingRows = rows.filter((r) => r.gating);
  const passCount = gatingRows.filter((r) => r.status === 'PASS').length;
  const allPass = !running && passCount === gatingRows.length;

  return (
    <main className="wa2-spike-shell">
      <header className="wa2-spike-header">
        <div>
          <h1 className="wa2-spike-title">WA2Port v{WA2_APP_VERSION} · M0 Spike</h1>
          <p className="wa2-spike-subtitle">
            Build {WA2_BUILD_NUMBER} · Platform capability probe (Worker, Main-Thread Range Proxy, AudioWorklet, WebGL2 LUT)
          </p>
        </div>
        <div className="wa2-spike-actions">
          <button
            type="button"
            className="wa2-btn"
            data-testid="spike-rerun"
            disabled={running}
            onClick={() => void executeAll(selectedFile)}
          >
            {running ? 'Running…' : 'Re-run'}
          </button>
          {!env.isNative && (
            <label className="wa2-btn wa2-file-label">
              <span>Test Local File</span>
              <input type="file" className="wa2-file-input" onChange={handleFileChange} />
            </label>
          )}
        </div>
      </header>

      <div
        className={`wa2-summary-banner ${
          running ? 'wa2-badge-running' : allPass ? 'wa2-badge-pass' : 'wa2-badge-fail'
        }`}
        data-testid="spike-summary"
      >
        <span>{running ? 'Running M0 checks…' : allPass ? 'ALL GATING CHECKS PASSED' : 'GATING CHECKS NEED ATTENTION'}</span>
        <span>
          {passCount} / {gatingRows.length} PASS
        </span>
      </div>

      <section className="wa2-meta-card" aria-label="Runtime environment">
        <div>
          <div className="wa2-meta-label">Platform</div>
          <div className="wa2-meta-value" data-testid="spike-platform">
            {env.platform} ({env.isNative ? 'native' : 'browser'})
          </div>
        </div>
        <div>
          <div className="wa2-meta-label">Origin</div>
          <div className="wa2-meta-value">{env.origin}</div>
        </div>
        {env.isNative && (
          <div>
            <div className="wa2-meta-label">Resource Root</div>
            <div className="wa2-meta-value">
              {resourceRoot ? `${resourceRoot.source}: ${resourceRoot.displayLabel ?? 'none'}` : 'probing…'}
            </div>
          </div>
        )}
      </section>

      <div className="wa2-table-wrap">
        <table className="wa2-spike-table" data-testid="spike-table">
          <thead>
            <tr>
              <th>Check</th>
              <th>Status</th>
              <th>Detail</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr
                key={row.id}
                data-testid={`spike-row-${row.id}`}
                data-status={row.status}
                data-gating={row.gating ? 'true' : 'false'}
              >
                <td className="wa2-check-name">
                  {row.id}
                  {!row.gating && <div className="wa2-non-gating-note">non-gating</div>}
                </td>
                <td>
                  <span
                    className={`wa2-badge ${
                      row.status === 'PASS'
                        ? 'wa2-badge-pass'
                        : row.status === 'FAIL'
                          ? 'wa2-badge-fail'
                          : row.status === 'INFO'
                            ? 'wa2-badge-info'
                            : 'wa2-badge-running'
                    }`}
                    data-testid={`spike-status-${row.id}`}
                  >
                    {row.status}
                  </span>
                </td>
                <td className="wa2-detail" data-testid={`spike-detail-${row.id}`}>
                  {row.detail}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <section className="wa2-preview-row">
        <canvas
          ref={canvasRef}
          width={64}
          height={64}
          className="wa2-webgl-canvas"
          data-testid="spike-webgl-canvas"
        />
        <div>
          <div className="wa2-meta-label">WebGL2 Premultiplied + 256×1 LUT Preview</div>
          <div className="wa2-detail">
            Source rgba(160, 96, 48, 255) → LUT (+40, +60, +80) → expected rgba(200, 156, 128, 255).
          </div>
        </div>
      </section>
    </main>
  );
}
