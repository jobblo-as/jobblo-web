const GlobalConfig = require('../models/GlobalConfig');
const settings = require('../services/config/settings');

exports.getConfigs = async (req, res) => {
  try {
    const configs = await GlobalConfig.find();
    res.status(200).json(configs);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error fetching configs' });
  }
};

// GET /api/config/:key is unauthenticated, so it serves only the flags the web/app read
// publicly. Everything else (STRIPE_TEST_MODE, dashboard settings) is admin-only via GET /.
const PUBLIC_CONFIG_KEYS = ['FREE_PRIVATE_JOBS_UNDER_10000', 'ADS_FOR_NON_SUBSCRIBERS'];

exports.getConfigByKey = async (req, res) => {
  try {
    const { key } = req.params;
    if (!PUBLIC_CONFIG_KEYS.includes(key))
      return res.status(404).json({ message: 'Config not found' });
    let config = await GlobalConfig.findOne({ key });

    // Fallback defaults if config is missing in DB
    if (!config) {
      const defaults = {
        ADS_FOR_NON_SUBSCRIBERS: { value: false },
        FREE_PRIVATE_JOBS_UNDER_10000: { value: false },
        STRIPE_TEST_MODE: { value: false },
      };

      if (defaults[key]) {
        return res.status(200).json({ key, ...defaults[key], isDefault: true });
      }

      return res.status(404).json({ message: 'Config not found' });
    }

    res.status(200).json(config);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error fetching config' });
  }
};

/** GET /api/config/public — the business settings the web and the app show (no login). */
exports.getPublicSettings = async (req, res) => {
  await settings.getSetting('SAFEPAY_FEE_PERCENT'); // re-reads the cache when stale
  res.set('Cache-Control', 'public, max-age=60');
  res.status(200).json(settings.publicSettings());
};

exports.updateConfig = async (req, res) => {
  try {
    const { key, value } = req.body;
    if (typeof key !== 'string' || !key)
      return res.status(400).json({ message: 'key is required' });
    // Business settings: validated and logged in one place.
    if (settings.DEFINITIONS[key]) {
      const result = await settings.updateSetting({
        key,
        value,
        admin: req.user,
        ip: req.ip,
        userAgent: req.headers?.['user-agent'],
      });
      if (result.error) return res.status(400).json({ message: result.error });
      const config = await GlobalConfig.findOne({ key });
      return res.status(200).json({ message: 'Config updated successfully', config });
    }
    const before = await GlobalConfig.findOne({ key }).lean();
    const config = await GlobalConfig.findOneAndUpdate(
      { key },
      { value },
      { new: true, upsert: true }
    );
    // Every switch (STRIPE_TEST_MODE too) leaves a trace of who changed it.
    await settings.logConfigChange({
      key,
      from: before ? before.value : null,
      to: value,
      admin: req.user,
      ip: req.ip,
      userAgent: req.headers?.['user-agent'],
      configId: config?._id,
    });
    res.status(200).json({ message: 'Config updated successfully', config });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error updating config' });
  }
};

exports.initializeConfigs = async (req, res) => {
  try {
    const defaultConfigs = [
      {
        key: 'FREE_PRIVATE_JOBS_UNDER_10000',
        value: true,
        description: 'Private users get free contact for jobs under 5,000 NOK',
      },
      {
        key: 'ADS_FOR_NON_SUBSCRIBERS',
        value: true,
        description: 'Enable ads for non-subscribers',
      },
      {
        key: 'STRIPE_TEST_MODE',
        value: false,
        description: 'Enable Stripe test mode (use test API keys)',
      },
    ];

    for (const config of defaultConfigs) {
      await GlobalConfig.findOneAndUpdate(
        { key: config.key },
        { $setOnInsert: config },
        { upsert: true }
      );
    }

    res.status(200).json({ message: 'Configs initialized successfully' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Server error initializing configs' });
  }
};
