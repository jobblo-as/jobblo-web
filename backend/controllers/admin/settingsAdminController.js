const AdminActivity = require('../../models/AdminActivity');
require('../../models/User'); // registered for populate('adminId')
const settings = require('../../services/config/settings');

/**
 * Admin "Innstillinger" (subscriptions spec, section 8 Settings): the free-contact limit, the
 * SafePay fee and the «Haster» price and duration, with the log of every config change.
 * Plans (contacts per package) are edited on the Planer page; this covers the rest.
 */

/** GET /api/admin/settings — the settings and the latest config changes. */
exports.listSettings = async (req, res) => {
  try {
    const [rows, history] = await Promise.all([
      settings.listSettings(),
      AdminActivity.find({ targetModel: 'GlobalConfig', action: 'settings_updated' })
        .sort({ createdAt: -1 })
        .limit(30)
        .populate({ path: 'adminId', select: 'name email' })
        .select('adminId description metadata createdAt')
        .lean(),
    ]);
    return res.json({
      success: true,
      data: {
        settings: rows,
        history: history.map((h) => ({
          id: String(h._id),
          at: h.createdAt,
          admin: h.adminId ? { name: h.adminId.name || '', email: h.adminId.email || '' } : null,
          key: h.metadata?.key ?? null,
          from: h.metadata?.from ?? h.metadata?.previousValue ?? null,
          to: h.metadata?.to ?? h.metadata?.newValue ?? null,
          description: h.description,
        })),
      },
    });
  } catch (error) {
    console.error('Admin settings list failed:', error.message);
    return res.status(500).json({ success: false, message: 'Kunne ikke hente innstillingene.' });
  }
};

/** PUT /api/admin/settings/:key  { value } */
exports.updateSetting = async (req, res) => {
  try {
    const { key } = req.params;
    if (!settings.DEFINITIONS[key]) {
      return res.status(404).json({ success: false, message: 'Ukjent innstilling.' });
    }
    const result = await settings.updateSetting({
      key,
      value: req.body?.value,
      admin: req.user,
      ip: req.ip,
      userAgent: req.headers?.['user-agent'],
    });
    if (result.error) return res.status(400).json({ success: false, message: result.error });
    return res.json({ success: true, data: { key, from: result.from, to: result.to } });
  } catch (error) {
    console.error('Admin setting update failed:', error.message);
    return res.status(500).json({ success: false, message: 'Kunne ikke lagre innstillingen.' });
  }
};
