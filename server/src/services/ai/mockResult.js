/**
 * Deterministic fake analysis result. Shape = the provisional AI contract.
 * Every entry must pass sanitizeAiResult. targetGeography is deliberately
 * absent so the normal scenario produces 1 Missing + 1 Please Review.
 */
export function buildMockResult({ scenario, slideCount }) {
  const meta = {
    slideCount: slideCount ?? null,
    parser: 'Vision Parser v2.4 (mock)',
  };

  if (scenario === 'empty') return { meta, fields: {} };

  return {
    meta,
    fields: {
      name: { value: 'Apex AI', sourceRef: 'Slide 1' },
      oneLineDescription: {
        value: 'AI-powered compliance automation for mid-market fintech teams.',
        sourceRef: 'Slide 2',
      },
      category: { value: 'Enterprise SaaS', sourceRef: 'Slide 2' },
      targetMarket: { value: 'Fintech compliance teams', sourceRef: 'Slide 6' },
      stage: { value: 'launched', sourceRef: 'Slide 14' },
      problemStatement: {
        value:
          'Compliance teams spend weeks manually reviewing documents, which slows down product launches and increases audit risk.',
        sourceRef: 'Slide 3',
      },
      proposedSolution: {
        value:
          'Apex AI reads regulatory documents and internal policies, flags gaps automatically and drafts remediation tasks.',
        sourceRef: 'Slide 4',
      },
      uvp: {
        value: 'Cuts compliance review time from weeks to hours.',
        sourceRef: 'Slide 5',
      },
      targetAudience: {
        value: 'Compliance officers at fintech companies with 50-500 employees',
        sourceRef: 'Slide 6',
      },
      // targetGeography intentionally absent -> becomes a "Missing" field.
      marketSizeSummary: {
        value: 'Global RegTech market growing fast',
        flag: {
          type: 'needs_review',
          note: 'The deck gives two different market sizes on slides 7 and 9. Please check.',
        },
        sourceRef: 'Slide 7',
      },
      revenueModel: {
        value: ['SaaS subscription', 'Usage-based'],
        sourceRef: 'Slide 10',
      },
      tam: {
        value: {
          amountUsd: 12000000000,
          description: 'Global RegTech spend',
        },
        sourceRef: 'Slide 7',
      },
      sam: {
        value: {
          amountUsd: 3000000000,
          description: 'Fintech compliance software',
        },
        sourceRef: 'Slide 7',
      },
      som: {
        value: {
          amountUsd: 150000000,
          description: 'Mid-market fintech in 3 regions',
        },
        sourceRef: 'Slide 8',
      },
      totalRegisteredUsers: { value: 1200, sourceRef: 'Slide 12' },
      monthlyActiveUsers: { value: 640, sourceRef: 'Slide 12' },
      mrrUsd: { value: 42000, sourceRef: 'Slide 12' },
      momGrowthPercent: { value: 14.5, sourceRef: 'Slide 12' },
      seekingInvestment: { value: true, sourceRef: 'Slide 16' },
      amountRequestedUsd: { value: 2500000, sourceRef: 'Slide 16' },
      equityOfferedPercent: { value: 12, sourceRef: 'Slide 16' },
      useOfFunds: {
        value:
          'Engineering hiring, go-to-market and compliance certifications.',
        sourceRef: 'Slide 17',
      },
    },
  };
}
