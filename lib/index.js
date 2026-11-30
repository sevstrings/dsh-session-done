/**
 * Host half of the session-notifier bundle.
 *
 * The plugin needs no Host service: `api-session/status` is already forwarded to
 * every Web Client by the session controller, so all of the behaviour lives in
 * the Client half (`./client`). This entry exists so the bundle row has a Host
 * plugin to attach to.
 */
export function apply() {}
