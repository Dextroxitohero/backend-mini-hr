const VISIBLE = /^[^\s\p{C}]$/u;
const LAST_LABEL = /^[A-Za-z]{2,63}$/;

/**
 * Dirección enmascarada (contrato §12.1): `juan@mail.empresa.com` →
 * `j***@m***.com`. `null` si no se puede enmascarar con ese formato.
 */
export function maskEmail(address: string): string | null {
  const parts = address.split('@');
  if (parts.length !== 2) return null;
  const labels = parts[1].split('.');
  const last = labels.at(-1) ?? '';
  // Por punto de código, para no partir un par sustituto.
  const [user = ''] = parts[0];
  const [domain = ''] = labels[0];
  if (
    labels.length < 2 ||
    !LAST_LABEL.test(last) ||
    !VISIBLE.test(user) ||
    !VISIBLE.test(domain)
  ) {
    return null;
  }
  return `${user}***@${domain}***.${last}`;
}
