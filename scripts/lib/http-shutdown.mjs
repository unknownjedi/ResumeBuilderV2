/**
 * Closes an HTTP server without letting keep-alive/streaming clients hang the
 * process. Idle sockets close immediately; after `graceMs` any remaining
 * connections are force-closed.
 */
export function closeHttpServerWithGrace(server, graceMs = 2_000) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      server.closeAllConnections?.();
      finish();
    }, graceMs);
    timer.unref?.();

    try {
      server.close(finish);
      server.closeIdleConnections?.();
    } catch {
      finish();
    }
  });
}
