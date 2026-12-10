const Product = require('../models/Product');
const Lead = require('../models/Lead');

// GET /api/dashboard/stats — admin only
async function getStats(req, res, next) {
  try {
    const [totalProducts, activeProducts, featuredProducts, totalLeads, recentProducts, recentLeads] =
      await Promise.all([
        Product.count(),
        Product.count("WHERE status = 'active'"),
        Product.count('WHERE featured = 1'),
        Lead.count(),
        Product.recent(5),
        Lead.recent(5),
      ]);

    res.json({
      success: true,
      stats: { totalProducts, activeProducts, featuredProducts, totalLeads },
      recentProducts,
      recentLeads,
    });
  } catch (err) {
    next(err);
  }
}

module.exports = { getStats };
