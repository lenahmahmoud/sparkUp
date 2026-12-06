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

const fileMetaSchema = new mongoose.Schema(
  {
    storageKey: { type: String, default: null },
    originalName: { type: String, default: null },
    mimeType: { type: String, default: null },
    sizeBytes: { type: Number, default: null },
    pageCount: { type: Number, default: null },
    uploadedAt: { type: Date, default: null },
  },
  { _id: false }
);

const fieldMetaSchema = new mongoose.Schema(
  {
    state: { type: String, enum: FIELD_META_STATES, required: true },
    source: { type: String, enum: FIELD_META_SOURCES, required: true },
    note: { type: String, default: null },
    sourceRef: { type: String, default: null },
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
    status: { type: String, default: null },
    completedAt: { type: Date, default: null },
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
    slug: { type: String, trim: true, lowercase: true, default: null },
    setupStep: {
      type: String,
      enum: SETUP_STEPS,
      default: 'upload',
    },
    revision: { type: Number, default: 0, min: 0 },
    profile: { type: mongoose.Schema.Types.Mixed, default: {} },
    fieldMeta: {
      type: Map,
      of: fieldMetaSchema,
      default: {},
    },
    deck: { type: fileMetaSchema, default: null },
    logo: { type: fileMetaSchema, default: null },
    lastAnalysis: { type: lastAnalysisSchema, default: null },
    publishedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

startupSchema.index({ ownerId: 1 }, { unique: true });
startupSchema.index(
  { slug: 1 },
  { unique: true, partialFilterExpression: { slug: { $type: 'string' } } }
);

export default mongoose.model('Startup', startupSchema);
