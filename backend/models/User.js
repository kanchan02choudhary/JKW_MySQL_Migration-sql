const { makeAccountModel } = require('./_account');
module.exports = makeAccountModel('users', { hasPhone: true });
