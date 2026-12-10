const { makeAccountModel } = require('./_account');
module.exports = makeAccountModel('admins', { roles: ['admin', 'superadmin'] });
