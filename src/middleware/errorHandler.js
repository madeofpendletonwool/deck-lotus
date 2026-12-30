/**
 * Global error handler middleware
 */
export function errorHandler(err, req, res, next) {
  let statusCode = err.statusCode || 500;
  let message = err.message || 'Internal server error';

  if (err.type?.startsWith('entity.') || err.type === 'encoding.unsupported') {
    // Express couldn't read the request. The error carries what was sent, password and all.
    message = err.type === 'entity.too.large' ? 'That is too large to send' : "Couldn't read that request";
  } else if (err.code === 'SQLITE_CONSTRAINT_TRIGGER') {
    statusCode = 400;
    message = 'A card count must be a whole number from 1 to 9,999';
  } else if (!err.statusCode) {
    if (/not found( or .*)?$/.test(message) && err.constructor === Error && !err.code) statusCode = 404;
    else if (/is required$|^Invalid /.test(message) && err.constructor === Error && !err.code) statusCode = 400;
    // Our own errors are plain ones with a message for people. The rest (SQLite, files, the network,
    // a bug) describe the inside of the server.
    else if (err.constructor !== Error || err.code || err.syscall) message = 'Something went wrong on the server';
  }
  if (statusCode >= 500) console.error('Error:', err.stack || message);

  // Send error response
  res.status(statusCode).json({
    error: message,
    ...(process.env.NODE_ENV === 'development' && statusCode >= 500 && { stack: err.stack }),
  });
}

/**
 * 404 handler
 */
export function notFoundHandler(req, res) {
  res.status(404).json({ error: 'Route not found' });
}
