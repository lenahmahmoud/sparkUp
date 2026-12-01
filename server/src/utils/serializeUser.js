export function serializeUser(user) {
  return {
    id: user.id ?? String(user._id),
    fullName: user.fullName,
    email: user.email,
    role: user.role,
    emailVerified: Boolean(user.emailVerifiedAt),
    createdAt: user.createdAt,
  };
}
