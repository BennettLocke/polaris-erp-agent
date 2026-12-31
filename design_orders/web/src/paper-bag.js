import * as three from 'three';
import { createBagTools } from '../../../apps/shared/geometry/paper-bag.js';

export const {
  BAG_ALLOWANCE, measureClosedBox, bagDimensions, createPaperBag, STRAP,
} = createBagTools(three, {
  strapWidth: 22, autoLength: false, includeLid: true,
});
