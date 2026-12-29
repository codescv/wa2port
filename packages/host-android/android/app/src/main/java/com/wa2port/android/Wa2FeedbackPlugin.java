package com.wa2port.android;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Android feedback & diagnostic log collector plugin skeleton.
 */
@CapacitorPlugin(name = "Wa2Feedback")
public class Wa2FeedbackPlugin extends Plugin {
    @PluginMethod
    public void collectNativeLogs(PluginCall call) {
        Wa2DiagLog.ExportOptions opts = new Wa2DiagLog.ExportOptions();
        opts.appDisplayName = "WA2Port";
        opts.projectAlias = "wa2port";
        opts.appVersion = Wa2PortOtaConfig.resolveBundledVersion(getContext());
        JSObject out = new JSObject();
        out.put("text", Wa2DiagLog.shared().buildExport(opts));
        call.resolve(out);
    }

    @PluginMethod
    public void sendFeedbackEmail(PluginCall call) {
        call.unimplemented("sendFeedbackEmail will be wired in M2");
    }
}
