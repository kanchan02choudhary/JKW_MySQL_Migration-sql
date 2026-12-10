// Replaces Mongoose's ValidationError so existing error-handling and admin-panel messages keep working.
class ValidationError extends Error {
  constructor(messages) {
    const list = Array.isArray(messages) ? messages : [messages];
    super(list.join(', '));
    this.name = 'ValidationError';
    this.errors = list.map((message) => ({ message }));
  }
}

module.exports = { ValidationError };
