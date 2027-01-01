// A raw model id as a header can show it: the same rule as the desktop's (src/shared/model-name.cjs).
import { besideLogo, modelName } from '../../../src/shared/model-name.cjs';

export const prettyModelId = modelName;
// `name` is what the transcript reader calls it, as on the desktop. Without one the id speaks, less the effort a Gemini id
// ends in ("gemini-4-hydrogen-low"): that has a badge of its own right beside it.
export const modelBesideLogo = (id, provider, { name = null, effort = null } = {}) => besideLogo(name
  || modelName(provider === 'gemini' && effort && String(id).endsWith(`-${effort}`) ? String(id).slice(0, -effort.length - 1) : id), provider);
