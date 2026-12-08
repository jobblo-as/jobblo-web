const SubscriptionPlan = require('../models/SubscriptionPlan');

// Adds the plans a database is missing, matched by name + type. An existing plan is never
// changed or deleted: its _id is what subscriptions point at (subscription_v2.planId), and its
// price and Stripe Price may have been set in the admin since. It used to delete every plan and
// insert new ones with new ids, which cut a live subscription off its plan.
//
// Values follow the subscriptions spec (20 November 2026, sections 2 and 3). The private plans
// were named "Plus" and "Pro" before: a database that already has those keeps them, and this seed
// would add "Flexible" and "Jobblo Plus" next to them. Rename the old plans in the admin first.
module.exports = async () => {
  const plans = [
    // ===== BUSINESS ===== (no free contacts under 5 000 kr: a paid plan or a bought contact)
    {
      name: 'Start',
      price: 199,
      type: 'business',
      entitlements: {
        freeContact: 10,
        perContactPrice: 39,
        ContactUnlock: 120, // 2 hours
        radius: 75,
        visibilityLevel: 2,
      },
      featuresText: ['10 kontakter per måned', 'Standard synlighet', 'Radius: 75 km'],
    },
    {
      name: 'Pro',
      price: 399,
      type: 'business',
      entitlements: {
        freeContact: 25,
        perContactPrice: 29,
        ContactUnlock: 30, // 30 minutes
        radius: 50,
        visibilityLevel: 3,
        hasBadge: true,
      },
      featuresText: [
        '25 kontakter per måned',
        'Prioritert synlighet',
        'Bedriftsmerke (Badge)',
        'Radius: 50 km',
      ],
    },
    {
      name: 'Premium',
      price: 599, // launch price (client, 2026-12-07); an existing database is changed in the admin
      type: 'business',
      entitlements: {
        freeContact: 40,
        perContactPrice: 19,
        ContactUnlock: 0, // Real-time
        radius: 15,
        visibilityLevel: 5,
        hasBadge: true,
        hasAnalytics: true,
      },
      featuresText: [
        '40 kontakter per måned',
        'Topp synlighet',
        'Verifisert merke & Analyse',
        'Tidlig tilgang til oppdrag',
      ],
    },

    // ===== PRIVATE ===== (free and unlimited contact on jobs under 5 000 kr on every plan)
    {
      name: 'Standard',
      price: 0,
      type: 'private',
      entitlements: {
        freeContact: 5,
        perContactPrice: 49,
        ContactUnlock: 120, // 2 hours
        radius: 75,
        visibilityLevel: 0,
        locationPrecision: 'approximate',
        maxJobsValue: 10000,
      },
      featuresText: [
        '5 kontakter per måned',
        'Omtrentlig posisjon',
        'Standard synlighet',
        'Gratis kontakt for oppdrag under 5 000 NOK',
      ],
    },
    {
      name: 'Flexible',
      price: 99,
      type: 'private',
      entitlements: {
        freeContact: 10,
        perContactPrice: 29,
        ContactUnlock: 60, // 1 hour
        radius: 50,
        visibilityLevel: 2,
        locationPrecision: 'exact',
        maxJobsValue: 20000,
      },
      featuresText: [
        '10 kontakter per måned',
        'Mer nøyaktig posisjon',
        'Bedre synlighet',
        '1 time raskere tilgang enn Standard',
        'Gratis kontakt for oppdrag under 5 000 NOK',
      ],
    },
    {
      name: 'Jobblo Plus',
      price: 149,
      type: 'private',
      entitlements: {
        freeContact: 20,
        perContactPrice: 19,
        ContactUnlock: 0, // Real-time
        radius: 15,
        visibilityLevel: 3,
        locationPrecision: 'exact',
        maxJobsValue: 50000,
      },
      featuresText: [
        '20 kontakter per måned',
        'Mest nøyaktig posisjon',
        'Høyest synlighet',
        'Sanntidstilgang til alle oppdrag',
        'Gratis kontakt for oppdrag under 5 000 NOK',
      ],
    },
  ];

  const result = await SubscriptionPlan.bulkWrite(
    plans.map((plan) => ({
      updateOne: {
        filter: { name: plan.name, type: plan.type },
        update: { $setOnInsert: plan },
        upsert: true,
      },
    }))
  );
  console.log(
    `💳 SubscriptionPlans: ${result.upsertedCount} added, ${plans.length - result.upsertedCount} already there`
  );
};
