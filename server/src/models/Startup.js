import mongoose from 'mongoose';

export const STARTUP_STATUSES = Object.freeze(['draft', 'published']);

export const SETUP_STEPS = Object.freeze([
  'upload',
  'processing',
  'review',
  'complete',
  'preview',
  'confirmation',
]);

export const FIELD_META_STATES = Object.freeze([
  'ai_extracted',
  'needs_review',
  'missing',
  'confirmed',
]);

export const FIELD_META_SOURCES = Object.freeze(['ai', 'user']);

const setupSchema = new mongoose.Schema(
  {
    currentStep: { type: String, enum: SETUP_STEPS, default: 'upload' },
    aiSkipped: { type: Boolean, default: false },
    lastSavedAt: { type: Date, default: null },
  },
  { _id: false }
);

const deckMetaSchema = new mongoose.Schema(
  {
    fileId: { type: String, default: null },
    originalName: { type: String, default: null },
    sizeBytes: { type: Number, default: null },
    pageCount: { type: Number, default: null },
    storageKey: { type: String, default: null },
    uploadedAt: { type: Date, default: null },
  },
  { _id: false }
);

const logoMetaSchema = new mongoose.Schema(
  {
    fileId: { type: String, default: null },
    originalName: { type: String, default: null },
    mimeType: { type: String, default: null },
    sizeBytes: { type: Number, default: null },
    storageKey: { type: String, default: null },
    uploadedAt: { type: Date, default: null },
  },
  { _id: false }
);

const lastAnalysisSchema = new mongoose.Schema(
  {
    jobId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'AnalysisJob',
      default: null,
    },
    deckFileId: { type: String, default: null },
    slideCount: { type: Number, default: null },
    parser: { type: String, default: null },
    appliedAt: { type: Date, default: null },
  },
  { _id: false }
);

const startupSchema = new mongoose.Schema(
  {
    ownerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    status: {
      type: String,
      enum: STARTUP_STATUSES,
      default: 'draft',
    },
    slug: { type: String, trim: true, lowercase: true, default: undefined },
    setup: { type: setupSchema, default: () => ({}) },
    // Kept for Phase 0 compatibility. Phase 2 and later use setup.currentStep.
    setupStep: {
      type: String,
      enum: SETUP_STEPS,
      default: 'upload',
    },
    revision: { type: Number, default: 0, min: 0 },
    profile: { type: mongoose.Schema.Types.Mixed, default: {} },
    fieldMeta: { type: mongoose.Schema.Types.Mixed, default: {} },
    deck: { type: deckMetaSchema, default: null },
    logo: { type: logoMetaSchema, default: null },
    lastAnalysis: { type: lastAnalysisSchema, default: null },
    publishedAt: { type: Date, default: null },
  },
  { timestamps: true, minimize: false }
);

startupSchema.index({ ownerId: 1 }, { unique: true });
startupSchema.index({ slug: 1 }, { unique: true, sparse: true });

export default mongoose.model('Startup', startupSchema);
