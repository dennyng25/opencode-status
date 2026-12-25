// name: OpenCode status
// author: Tejas-MD (adapted for OpenCode)
// description: shows what OpenCode is doing (working, retry, waiting permission, idle, error) as a pill on the bar

// Adapted from topbar-agent-status by Tejas-MD (MIT):
// https://github.com/Tejas-MD/topbar-agent-status
//
// The OpenCode half is a global OpenCode plugin. It writes `status = ...` into this
// mod's settings file (%APPDATA%\WinRust\mods\settings\opencode-status.ini);
// setting() reads it fresh every time. The first run creates that file, empty,
// which hides the pill. Each shown OpenCode session renews its `s.<session>`
// line and `until` every 30 seconds; lines not renewed for 75 seconds expire.
widget "Agent" 2.sec {
    let ends = setting("until", "")
    if ends != "" && now() < ends { setting("status", "") } else { "" }
}
