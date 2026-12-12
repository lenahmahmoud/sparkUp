import mongoose from 'mongoose';

export const INVESTOR_STATUSES = Object.freeze(['draft', 'published']);

const setupSchema = new mongoose.Schema(
  {
    currentStep: { type: String, default: 'overview' },
    furthestStep: { type: String, default: 'overview' },
    lastSavedAt: { type: Date, default: null },
  },
  { _id: false }
);

// Phase 2 model. Profile is written only with dotted $set paths; defaults are
// filled on read by normalizeProfile(). Investments are plain objects validated
// by the investment schema before writing.
const investorSchema = new mongoose.Schema(
  {
    ownerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    status: {
      type: String,
      enum: INVESTOR_STATUSES,
      default: 'draft',
    },
    slug: { type: String, trim: true, lowercase: true, default: undefined },
    publishedAt: { type: Date, default: null },
    discoverable: { type: Boolean, default: true },
    setup: { type: setupSchema, default: () => ({}) },
    profile: { type: mongoose.Schema.Types.Mixed, default: {} },
    investments: { type: [mongoose.Schema.Types.Mixed], default: [] },
    consentAcceptedAt: { type: Date, default: null },
    revision: { type: Number, default: 0, min: 0 },
  },
  { timestamps: true, minimize: false }
);

investorSchema.index({ ownerId: 1 }, { unique: true });
investorSchema.index({ slug: 1 }, { unique: true, sparse: true });

export default mongoose.model('Investor', investorSchema);
