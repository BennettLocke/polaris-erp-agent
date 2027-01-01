import { request } from './request';
import { normalizeCategoryList } from '../utils/category';

export function getCategories() {
  return request('/api/mini/goods/category', { method: 'POST', auth: false }).then((data) => normalizeCategoryList(data.category || []));
}
