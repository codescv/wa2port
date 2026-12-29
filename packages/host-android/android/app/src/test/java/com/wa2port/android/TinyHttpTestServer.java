package com.wa2port.android;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.Closeable;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;

/**
 * Pure {@code java.net.ServerSocket} HTTP/1.1 test server (zero {@code com.sun.*} imports so it
 * compiles cleanly against Android's unit-test bootclasspath).
 */
final class TinyHttpTestServer implements Closeable {
    static final class Request {
        final String method;
        final String path;
        final Map<String, String> headers;

        Request(String method, String path, Map<String, String> headers) {
            this.method = method;
            this.path = path;
            this.headers = headers;
        }
    }

    static final class Response {
        final int status;
        final String reason;
        final Map<String, String> headers = new LinkedHashMap<>();
        final byte[] body;

        Response(int status, String reason, byte[] body) {
            this.status = status;
            this.reason = reason;
            this.body = body != null ? body : new byte[0];
        }

        Response header(String name, String value) {
            headers.put(name, value);
            return this;
        }
    }

    interface Handler {
        Response handle(Request request) throws Exception;
    }

    private final ServerSocket serverSocket;
    private final Handler handler;
    private volatile boolean running = true;
    private final Thread acceptThread;

    TinyHttpTestServer(Handler handler) throws IOException {
        this.serverSocket = new ServerSocket(0, 16, InetAddress.getByName("127.0.0.1"));
        this.handler = handler;
        this.acceptThread = new Thread(this::acceptLoop, "tiny-http-test");
        this.acceptThread.setDaemon(true);
        this.acceptThread.start();
    }

    String baseUrl() {
        return "http://127.0.0.1:" + serverSocket.getLocalPort();
    }

    private void acceptLoop() {
        while (running) {
            try {
                Socket socket = serverSocket.accept();
                Thread worker = new Thread(() -> handleSocket(socket), "tiny-http-conn");
                worker.setDaemon(true);
                worker.start();
            } catch (IOException e) {
                if (!running) break;
            }
        }
    }

    private void handleSocket(Socket socket) {
        try (Socket s = socket) {
            s.setSoTimeout(5_000);
            InputStream in = new BufferedInputStream(s.getInputStream());
            String requestLine = readLine(in);
            if (requestLine == null || requestLine.isEmpty()) return;
            String[] parts = requestLine.split(" ");
            if (parts.length < 2) return;
            String method = parts[0];
            String path = parts[1];

            Map<String, String> headers = new LinkedHashMap<>();
            int contentLength = 0;
            String line;
            while ((line = readLine(in)) != null && !line.isEmpty()) {
                int colon = line.indexOf(':');
                if (colon > 0) {
                    String k = line.substring(0, colon).trim().toLowerCase(Locale.ROOT);
                    String v = line.substring(colon + 1).trim();
                    headers.put(k, v);
                    if ("content-length".equals(k)) {
                        try { contentLength = Integer.parseInt(v); } catch (NumberFormatException ignored) {}
                    }
                }
            }
            if (contentLength > 0) {
                byte[] discard = new byte[Math.min(contentLength, 64 * 1024)];
                int remaining = contentLength;
                while (remaining > 0) {
                    int n = in.read(discard, 0, Math.min(discard.length, remaining));
                    if (n < 0) break;
                    remaining -= n;
                }
            }

            Response resp;
            try {
                resp = handler.handle(new Request(method, path, headers));
            } catch (Throwable t) {
                resp = new Response(500, "Internal Server Error", new byte[0]);
            }

            StringBuilder sb = new StringBuilder();
            sb.append("HTTP/1.1 ").append(resp.status).append(' ').append(resp.reason).append("\r\n");
            for (Map.Entry<String, String> e : resp.headers.entrySet()) {
                sb.append(e.getKey()).append(": ").append(e.getValue()).append("\r\n");
            }
            sb.append("Content-Length: ").append(resp.body.length).append("\r\n");
            sb.append("Connection: close\r\n\r\n");

            OutputStream out = s.getOutputStream();
            out.write(sb.toString().getBytes(StandardCharsets.US_ASCII));
            if (resp.body.length > 0 && !"HEAD".equalsIgnoreCase(method)) {
                out.write(resp.body);
            }
            out.flush();
        } catch (Throwable ignored) {}
    }

    private static String readLine(InputStream in) throws IOException {
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        int prev = -1;
        int cur;
        while ((cur = in.read()) != -1) {
            if (cur == '\n') {
                byte[] raw = bos.toByteArray();
                int len = (prev == '\r' && raw.length > 0) ? raw.length - 1 : raw.length;
                return new String(raw, 0, len, StandardCharsets.US_ASCII);
            }
            bos.write(cur);
            prev = cur;
        }
        return bos.size() == 0 ? null : new String(bos.toByteArray(), StandardCharsets.US_ASCII);
    }

    @Override
    public void close() throws IOException {
        running = false;
        serverSocket.close();
    }
}
