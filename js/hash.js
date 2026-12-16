// Shared by the browser and scripts/set-passphrase.mjs
export async function hashPassphrase(passphrase, salt) {
  const bytes = new TextEncoder().encode(`${salt}:${passphrase.trim().toLowerCase()}`);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
