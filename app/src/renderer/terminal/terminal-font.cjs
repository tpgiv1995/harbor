'use strict';

// The terminal's font. Harbor Mono comes first and holds every digit, so no zero has a mark through it; the
// others only fill in symbols it lacks. A terminal measures its cells once, from the font that is there at that
// moment, so one opened before the file has loaded starts on the fallbacks and is switched over (measuring again).
const FALLBACKS = "'JetBrains Mono', ui-monospace, monospace";
const FONT_FAMILY = `'Harbor Mono', ${FALLBACKS}`;
const FACES = ["13px 'Harbor Mono'", "bold 13px 'Harbor Mono'"];

const loaded = (fonts) => FACES.every((face) => fonts.check(face));
const load = (fonts) => Promise.all(FACES.map((face) => fonts.load(face))).then(() => loaded(fonts), () => false);

module.exports = { FALLBACKS, FONT_FAMILY, load, loaded };
