/** Orca's limits for status bar text and tooltips, counted in UTF-16 units. */
export const TEXT_MAX = 64;
export const TIP_MAX = 256;
/** Cuts `text` to `max` UTF-16 units without splitting a character made of two. */
export function fit(text, max) {
    if (text.length <= max)
        return text;
    let out = "";
    for (const char of text) {
        if (out.length + char.length > max)
            break;
        out += char;
    }
    return out;
}
