/**
 * Determine whether the current page query selects the dedicated cast receiver view.
 * @param {string} [search]
 */
export function isCastReceiverUrl(search = globalThis.location?.search ?? '') {
  try {
    return new URLSearchParams(search).get('receiver') === '1';
  } catch {
    return false;
  }
}

/**
 * Normalize an optional Google Cast App ID (`[A-Za-z0-9_-]{4,16}`).
 * @param {string} [raw]
 */
export function sanitizeCastAppId(raw = '') {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  return /^[A-Za-z0-9_-]{4,16}$/.test(trimmed) ? trimmed : '';
}

/**
 * Build candidate URLs passed to W3C `PresentationRequest`, placing an optional
 * `cast:<APP_ID>` receiver ahead of the local `?receiver=1` page URL.
 * @param {string} receiverUrl
 * @param {string} [castAppId]
 */
export function buildPresentationUrls(receiverUrl, castAppId = '') {
  const cleanId = sanitizeCastAppId(castAppId);
  return cleanId ? [`cast:${cleanId}`, receiverUrl] : [receiverUrl];
}
