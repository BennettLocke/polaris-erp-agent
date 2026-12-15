import type { TaobaoDetailExportJob } from "@/types";

export type BagImageExportPreview = {
  product_id: number;
  spu_id: number;
  title: string;
  manifest_token: string;
  image_count: number;
  groups: { key: "main" | "color" | "detail"; label: string; images: { url: string; name: string }[] }[];
};

export type BagImageExportTask = {
  kind: "bag-images";
  job: TaobaoDetailExportJob;
  productName: string;
  productId: number;
  includeMainImage: boolean;
  createdAt: number;
  downloaded?: boolean;
  expired?: boolean;
  error?: string;
};
