import * as three from 'three';
import { createRegionTools } from '../../../../../../shared/geometry/design-region.js';

export const {
  REGION_NAMES, MAX_INNERS, regionName, guideKey, namedRegions, boxPanels, designRegion, resolveRegions, frontWindow,
} = createRegionTools(three);
