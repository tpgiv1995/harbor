// A raw model id as a header can show it: the same rule as the desktop's (src/shared/model-name.cjs).
import { besideLogo, modelName } from '../../../src/shared/model-name.cjs';

export const prettyModelId = modelName;
export const modelBesideLogo = (id, provider) => besideLogo(modelName(id), provider);
