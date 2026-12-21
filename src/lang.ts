/**
 * Language tags shared by the worker and the panel, so it must stay free of Node imports.
 * say prints locales as "en_US"; everything here turns them into BCP-47 ("en-US").
 */

const TAG = /^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8}){0,3}$/;

/** "en_US" (say, SAPI) -> "en-US". */
export function bcp47(tag: string | undefined): string | undefined {
  if (!tag) return undefined;
  const out = tag.replace(/_/g, "-");
  return TAG.test(out) ? out : undefined;
}
