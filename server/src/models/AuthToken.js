import mongoose from 'mongoose';

const authTokenSchema = new mongoose.Schema(
  {
    type: {
      type: String,
      required: true,
      enum: ['verify_email', 'reset_password', 'google_signup', 'google_link'],
    },
    tokenHash: { type: String, required: true, unique: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    email: { type: String, required: true },
    googleId: { type: String, default: undefined },
    fullName: { type: String, default: undefined },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true }
);

authTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export default mongoose.model('AuthToken', authTokenSchema);
