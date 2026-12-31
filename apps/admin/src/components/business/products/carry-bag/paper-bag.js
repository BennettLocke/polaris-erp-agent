import * as three from 'three';
import { createBagTools } from '../../../../../../shared/geometry/paper-bag.js';

export const {
  BAG_ALLOWANCE, measureClosedBox, bagDimensions, createPaperBag, STRAP, defaultStrap,
} = createBagTools(three, {
  strapWidth: 20, autoLength: true, includeLid: false,
});
