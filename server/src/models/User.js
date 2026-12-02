import mongoose from 'mongoose';

export const TERMS_VERSION = '1.0';

const userSchema = new mongoose.Schema(
  {
    fullName: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 80,
    },
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      maxlength: 254,
    },
    passwordHash: { type: String, select: false },
    googleId: {
      type: String,
      default: undefined,
      set: (value) => value || undefined,
    },
    role: {
      type: String,
      required: true,
      enum: ['entrepreneur', 'technical', 'investor'],
    },
    emailVerifiedAt: { type: Date, default: null },
    pendingSince: { type: Date, default: Date.now },
    termsAcceptedAt: { type: Date, required: true },
    termsVersion: {
      type: String,
      required: true,
      enum: [TERMS_VERSION],
      immutable: true,
    },
  },
  { timestamps: true }
);

userSchema.index(
  { googleId: 1 },
  { unique: true, partialFilterExpression: { googleId: { $type: 'string' } } }
);

export default mongoose.model('User', userSchema);
