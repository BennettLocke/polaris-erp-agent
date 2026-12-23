<template>
  <view
    class="sj-product-gallery"
    :class="[fitClass, compactClass, customClass]"
    :style="galleryStyle"
  >
    <view
      class="sj-product-gallery__frame"
      :class="{ 'sj-product-gallery__frame--model': isModelActive && modelExpanded && modelHeight > 0 }"
      :style="frameStyle"
    >
      <swiper
        v-if="imageItems.length || hasModel"
        class="sj-product-gallery__swiper"
        :current="activeIndex"
        :duration="220"
        @change="handleSwiperChange"
      >
        <swiper-item v-if="hasModel" key="model" class="sj-product-gallery__slide">
          <view class="sj-product-gallery__model-entry" :style="modelBackgroundStyle" @tap="expandModel">
            <image
              v-if="modelPoster"
              :key="modelPoster"
              class="sj-product-gallery__model-poster"
              :src="modelPoster"
              mode="aspectFit"
              :data-poster-source="modelPoster"
              @load="handlePosterLoad"
              @error="handlePosterError"
            />
            <view v-else class="sj-product-gallery__placeholder"></view>
          </view>
        </swiper-item>
        <swiper-item
          v-for="(item, index) in imageItems"
          :key="imageGeneration + ':' + item + index"
          class="sj-product-gallery__slide"
        >
          <view class="sj-product-gallery__slide-inner" @tap="previewImage(index)">
            <image
              class="sj-product-gallery__media"
              :src="queuedImageSources[index]"
              :mode="imageMode"
              :data-image-source="item"
              :data-image-generation="imageGeneration"
              @load="handleImageLoad(index, $event)"
              @error="handleImageError(index, $event)"
            />
            <view v-if="failedImageIndexes[index]" class="sj-product-gallery__placeholder">
              <slot name="empty">{{ emptyText }}</slot>
            </view>
          </view>
        </swiper-item>
      </swiper>
      <view v-else class="sj-product-gallery__placeholder">
        <slot name="empty">{{ emptyText }}</slot>
      </view>
      <view
        v-if="hasModel"
        class="sj-product-gallery__model-overlay"
        :class="{
          'sj-product-gallery__model-overlay--active': isModelActive && (modelExpanded || !isPosterReady),
          'sj-product-gallery__model-overlay--interactive': isModelActive && modelExpanded,
        }"
      >
        <slot name="model" :active="modelSettled" :settled="modelSettled"></slot>
      </view>
      <button
        v-if="isModelActive && !modelExpanded"
        class="sj-product-gallery__expand-button"
        @tap.stop="expandModel"
      >
        <image class="sj-product-gallery__hint-arrow" src="/static/icons/lucide/model-circle-arrow-down.svg" mode="aspectFit" />
        <text>展开模型</text>
        <image class="sj-product-gallery__hint-arrow" src="/static/icons/lucide/model-circle-arrow-down.svg" mode="aspectFit" />
      </button>
      <view v-if="loading && !isModelActive" class="sj-product-gallery__loading"></view>
      <view v-if="hasModel && !isModelActive && activeImageIndex === 0" class="sj-product-gallery__model-hint" aria-hidden="true">
        <image class="sj-product-gallery__hint-arrow" src="/static/icons/lucide/model-circle-arrow-right.svg" mode="aspectFit" />
        <text>右滑查看模型</text>
        <image class="sj-product-gallery__hint-arrow" src="/static/icons/lucide/model-circle-arrow-right.svg" mode="aspectFit" />
      </view>
      <view v-if="colorSwatches.length && !isModelActive" class="sj-product-gallery__swatches">
        <view
          v-for="(color, index) in colorSwatches"
          :key="color + index"
          class="sj-product-gallery__swatch"
          :class="{
            'sj-product-gallery__swatch--active': index === activeSwatchIndex,
            'sj-product-gallery__swatch--light': color.isLight,
          }"
          :style="{ background: color.value || color }"
        ></view>
      </view>
      <view v-if="showCounter && imageItems.length > 1 && !isModelActive" class="sj-product-gallery__counter">
        {{ activeImageIndex + 1 }}/{{ imageItems.length }}
      </view>
    </view>

    <view
      v-if="showThumbs && (hasModel || imageItems.length > 1)"
      class="sj-product-gallery__thumb-row"
    >
      <button
        v-if="hasModel"
        id="sj-gallery-model"
        class="sj-product-gallery__model-button"
        :class="{ 'is-active': isModelActive }"
        aria-label="3D模型"
        @tap="selectModel"
      >
        <image class="sj-product-gallery__model-icon" src="/static/icons/lucide/model-box.svg" mode="aspectFit" />
        <text>3D模型</text>
      </button>
      <scroll-view
        class="sj-product-gallery__thumbs"
        scroll-x
        :show-scrollbar="false"
        :scroll-into-view="selectedThumbId"
        :scroll-with-animation="true"
      >
        <view class="sj-product-gallery__thumb-track">
          <view
            v-for="(item, index) in imageItems"
            :key="item + index"
            :id="'sj-gallery-photo-' + index"
            class="sj-product-gallery__thumb"
            :class="{ 'is-active': index === activeImageIndex }"
            @tap="selectImage(index)"
          >
            <image class="sj-product-gallery__thumb-image" :src="queuedImageSources[index]" mode="aspectFill" />
          </view>
        </view>
      </scroll-view>
    </view>
  </view>
</template>

<script>
import modelRenderProfile from '../config/model-render-profile.json';

function imageFromItem(item) {
  if (!item) return "";
  if (typeof item === "string") return item;
  return item.images || item.url || item.src || item.image || "";
}

function normalizeSwatch(item) {
  if (!item) return null;
  if (typeof item === "string") return { value: item, isLight: false };
  const value = item.hex || item.color || item.value || "";
  if (!value) return null;
  return {
    value,
    isLight: Boolean(item.isLight),
  };
}

function clampGalleryIndex(value, imageCount, hasModel) {
  const index = Math.floor(Number(value)) || 0;
  return Math.max(0, Math.min(index, Math.max(0, imageCount - 1 + Number(hasModel))));
}

export default {
  name: "SjProductGallery",
  emits: ["change", "settled", "expand-model", "poster-ready", "poster-error"],
  props: {
    images: { type: Array, default: () => [] },
    hasModel: { type: Boolean, default: false },
    modelHeight: { type: Number, default: 0 },
    modelExpanded: { type: Boolean, default: false },
    modelPoster: { type: String, default: "" },
    pageActive: { type: Boolean, default: true },
    ratio: { type: Number, default: 1 },
    radius: { type: String, default: "14px" },
    fit: { type: String, default: "contain" },
    active: { type: Number, default: 0 },
    loading: { type: Boolean, default: false },
    showThumbs: { type: Boolean, default: true },
    showCounter: { type: Boolean, default: true },
    colors: { type: Array, default: () => [] },
    compact: { type: Boolean, default: false },
    emptyText: { type: String, default: "暂无图片" },
    scale: { type: Number, default: 1 },
    customClass: { type: String, default: "" },
  },
  data() {
    const imageCount = this.images.map(imageFromItem).filter(Boolean).length;
    return {
      activeIndex: clampGalleryIndex(this.active, imageCount, this.hasModel),
      failedImageIndexes: {},
      imageGeneration: 0,
      queuedImageCount: imageCount ? 1 : 0,
      loadedImageIndexes: {},
      loadedPosterPath: "",
      transitionSettled: false,
      transitionTimer: null,
      transitionGeneration: 0,
    };
  },
  computed: {
    modelBackgroundStyle() {
      return { backgroundColor: modelRenderProfile.settings.background };
    },
    imageItems() {
      return this.images.map(imageFromItem).filter(Boolean);
    },
    mediaState() {
      return { images: this.imageItems, hasModel: this.hasModel, active: this.active };
    },
    isModelActive() {
      return this.hasModel && this.activeIndex === 0;
    },
    activeImageIndex() {
      if (this.isModelActive || !this.imageItems.length) return -1;
      return this.activeIndex - Number(this.hasModel);
    },
    selectedThumbId() {
      return this.activeImageIndex >= 0 ? `sj-gallery-photo-${this.activeImageIndex}` : "";
    },
    isPosterReady() {
      return Boolean(this.modelPoster) && this.loadedPosterPath === this.modelPoster;
    },
    modelSettled() {
      return this.isModelActive && this.pageActive && this.transitionSettled;
    },
    frameStyle() {
      return this.isModelActive && this.modelExpanded && this.modelHeight > 0
        ? { "--sj-product-gallery-model-height": `${this.modelHeight}px` } : {};
    },
    queuedImageSources() {
      return this.imageItems.map((item, index) => (index < this.queuedImageCount ? item : ""));
    },
    activeImage() {
      return this.imageItems[this.activeImageIndex] || "";
    },
    colorSwatches() {
      return this.colors
        .map(normalizeSwatch)
        .filter(Boolean);
    },
    activeSwatchIndex() {
      if (this.isModelActive) return -1;
      if (!this.colorSwatches.length) return -1;
      if (this.activeImageIndex <= 0) return -1;
      return Math.min(this.activeImageIndex - 1, this.colorSwatches.length - 1);
    },
    imageMode() {
      return this.fit === "cover" ? "aspectFill" : "aspectFit";
    },
    fitClass() {
      return this.fit === "cover" ? "sj-product-gallery--cover" : "";
    },
    compactClass() {
      return this.compact ? "sj-product-gallery--compact" : "";
    },
    galleryStyle() {
      return {
        "--sj-product-gallery-ratio": this.ratio,
        "--sj-product-gallery-radius": this.radius,
        "--sj-product-gallery-scale": this.scale,
      };
    },
  },
  watch: {
    mediaState(current, previous) {
      const items = current.images;
      const previousItems = previous.images;
      const imagesChanged = items.length !== previousItems.length
        || items.some((item, index) => item !== previousItems[index]);
      if (imagesChanged) this.resetImageQueue();
      // Reconcile the whole prop update once, before translating photo/media indexes.
      if (current.active !== previous.active) {
        this.selectMedia(current.active, current.hasModel !== previous.hasModel);
        return;
      }
      const wasModelActive = previous.hasModel && this.activeIndex === 0;
      const previousIndex = this.activeIndex - Number(previous.hasModel);
      const previousImage = previousItems[previousIndex];
      const matchingIndex = items[previousIndex] === previousImage ? previousIndex : items.indexOf(previousImage);
      const photoIndex = Math.max(0, Math.min(matchingIndex >= 0 ? matchingIndex : previousIndex, items.length - 1));
      const nextIndex = (wasModelActive && current.hasModel) || !items.length
        ? 0 : photoIndex + Number(current.hasModel);
      this.selectMedia(nextIndex, current.hasModel !== previous.hasModel);
    },
    modelHeight() {
      if (this.isModelActive) this.restartModelTransition();
    },
    modelExpanded() {
      this.restartModelTransition();
    },
    modelPoster(current, previous) {
      if (current !== previous) this.loadedPosterPath = "";
    },
    pageActive() {
      this.restartModelTransition();
    },
  },
  mounted() {
    this.emitSelection();
    this.restartModelTransition();
  },
  beforeUnmount() {
    this.cancelModelTransition();
  },
  methods: {
    cancelModelTransition() {
      this.transitionGeneration += 1;
      if (this.transitionTimer !== null) clearTimeout(this.transitionTimer);
      this.transitionTimer = null;
      this.transitionSettled = false;
      this.$emit("settled", { index: this.activeIndex, settled: false });
    },
    restartModelTransition() {
      this.cancelModelTransition();
      if (!this.isModelActive || !this.pageActive) return;
      const generation = this.transitionGeneration;
      this.transitionTimer = setTimeout(() => {
        if (generation !== this.transitionGeneration || !this.isModelActive || !this.pageActive) return;
        this.transitionTimer = null;
        this.transitionSettled = true;
        this.$emit("settled", { index: this.activeIndex, settled: true });
      }, 220);
    },
    resetImageQueue() {
      this.imageGeneration += 1;
      this.queuedImageCount = this.imageItems.length ? 1 : 0;
      this.loadedImageIndexes = {};
      this.failedImageIndexes = {};
    },
    queueNextImage(index) {
      if (index < 0 || index >= this.queuedImageCount || index >= this.imageItems.length) return;
      if (this.loadedImageIndexes[index]) return;
      this.loadedImageIndexes = {
        ...this.loadedImageIndexes,
        [index]: true,
      };
      if (index >= this.queuedImageCount - 1 && this.queuedImageCount < this.imageItems.length) {
        this.queuedImageCount += 1;
      }
    },
    selectImage(index) {
      if (!this.imageItems.length) return;
      const imageIndex = clampGalleryIndex(index, this.imageItems.length, false);
      this.selectMedia(imageIndex + Number(this.hasModel));
    },
    selectMedia(index, forceTransition = false) {
      const nextIndex = clampGalleryIndex(index, this.imageItems.length, this.hasModel);
      const changed = nextIndex !== this.activeIndex;
      this.activeIndex = nextIndex;
      if (changed || forceTransition) this.restartModelTransition();
      this.emitSelection();
    },
    emitSelection() {
      this.$emit("change", {
        index: this.activeIndex,
        imageIndex: this.activeImageIndex,
        image: this.activeImage,
        type: this.isModelActive ? "model" : "image",
      });
    },
    selectModel() {
      if (!this.hasModel) return;
      this.selectMedia(0);
      this.$emit("expand-model");
    },
    expandModel() {
      if (!this.isModelActive || this.modelExpanded) return;
      this.$emit("expand-model");
    },
    handlePosterLoad(event) {
      const data = event?.currentTarget?.dataset || event?.target?.dataset;
      const path = data?.posterSource;
      if (!path || path !== this.modelPoster || this.loadedPosterPath === path) return;
      this.loadedPosterPath = path;
      this.$emit("poster-ready", { path });
    },
    handlePosterError(event) {
      const path = (event?.currentTarget?.dataset || event?.target?.dataset)?.posterSource;
      if (!path || path !== this.modelPoster) return;
      this.loadedPosterPath = "";
      this.$emit("poster-error", { path });
    },
    handleSwiperChange(event) {
      const index = Number(event && event.detail && event.detail.current) || 0;
      if (this.isModelActive && this.modelExpanded && index !== 0) return;
      // Programmatic echoes can arrive after a newer thumbnail selection.
      if (event?.detail?.source === "" && index !== this.activeIndex) return;
      const swipeIntoModel = this.hasModel && index === 0 && this.activeIndex !== 0
        && event?.detail?.source === "touch";
      this.selectMedia(index);
      if (swipeIntoModel) this.$emit("expand-model");
    },
    isCurrentImageEvent(index, event) {
      const data = event?.currentTarget?.dataset || event?.target?.dataset;
      return index >= 0 && index < this.queuedImageCount && index < this.imageItems.length
        && (data?.imageSource === undefined || data.imageSource === this.imageItems[index])
        && (data?.imageGeneration === undefined || Number(data.imageGeneration) === this.imageGeneration);
    },
    handleImageLoad(index, event) {
      if (!this.isCurrentImageEvent(index, event)) return;
      if (this.failedImageIndexes[index]) {
        const failed = { ...this.failedImageIndexes };
        delete failed[index];
        this.failedImageIndexes = failed;
      }
      this.queueNextImage(index);
    },
    handleImageError(index, event) {
      if (!this.isCurrentImageEvent(index, event)) return;
      this.failedImageIndexes = { ...this.failedImageIndexes, [index]: true };
      this.queueNextImage(index);
    },
    previewImage(index = this.activeImageIndex) {
      if (Number(index) < 0) return;
      const urls = this.imageItems;
      const safeIndex = Math.max(0, Math.min(Number(index) || 0, urls.length - 1));
      const current = urls[safeIndex];
      if (!current || !urls.length) return;
      if (typeof uni === "undefined" || typeof uni.previewImage !== "function") return;
      uni.previewImage({ urls, current });
    },
  },
};
</script>

<style scoped>
.sj-product-gallery {
  box-sizing: border-box;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  display: grid;
  gap: 0;
  overflow: hidden;
  color: #18181b;
  font-family: "PingFang SC", "PingFang TC", "Microsoft YaHei UI", "Microsoft YaHei", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  letter-spacing: 0;
}

.sj-product-gallery__frame {
  box-sizing: border-box;
  position: relative;
  width: 100%;
  max-width: 100%;
  overflow: hidden;
  border: 1px solid #e4e4e7;
  border-radius: calc(var(--sj-product-gallery-radius, 14px) * var(--sj-product-gallery-scale, 1)) calc(var(--sj-product-gallery-radius, 14px) * var(--sj-product-gallery-scale, 1)) 0 0;
  background: #f4f4f5;
}

.sj-product-gallery__frame::before {
  content: "";
  display: block;
  padding-bottom: calc(100% / var(--sj-product-gallery-ratio, 1));
  transition: padding-bottom 220ms ease;
}

.sj-product-gallery__frame--model::before {
  padding-bottom: var(--sj-product-gallery-model-height);
}

.sj-product-gallery__model-overlay {
  position: absolute;
  inset: 0;
  z-index: 1;
  width: 100%;
  height: 100%;
  visibility: hidden;
  pointer-events: none;
}

.sj-product-gallery__model-overlay--active {
  visibility: visible;
}

.sj-product-gallery__model-overlay--interactive {
  pointer-events: auto;
}

.sj-product-gallery__expand-button {
  position: absolute;
  z-index: 2;
  left: 50%;
  bottom: calc(16px * var(--sj-product-gallery-scale, 1));
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  justify-content: center;
  gap: calc(8px * var(--sj-product-gallery-scale, 1));
  max-width: calc(100% - 24px);
  min-height: 44px;
  margin: 0;
  padding: 0 12px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: #71717a;
  font-size: 14px;
  line-height: 20px;
  white-space: nowrap;
}

.sj-product-gallery__expand-button::after {
  border: 0;
}

.sj-product-gallery__model-hint {
  position: absolute;
  left: 20px;
  top: 50%;
  transform: translateY(-50%);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  box-sizing: border-box;
  width: 24px;
  background: transparent;
  color: #fff;
  opacity: .65;
  pointer-events: none;
}

.sj-product-gallery__model-hint text {
  width: 1em;
  white-space: normal;
  word-break: break-all;
  font-size: 11px;
  line-height: 18px;
  text-align: center;
}

.sj-product-gallery__hint-arrow { width: 20px; height: 20px; flex-shrink: 0; }

.sj-product-gallery__swiper,
.sj-product-gallery__slide,
.sj-product-gallery__slide-inner,
.sj-product-gallery__model-entry,
.sj-product-gallery__model-poster,
.sj-product-gallery__media,
.sj-product-gallery__placeholder,
.sj-product-gallery__loading {
  position: absolute;
  inset: 0;
}

.sj-product-gallery__swiper,
.sj-product-gallery__slide,
.sj-product-gallery__slide-inner,
.sj-product-gallery__model-entry {
  width: 100%;
  height: 100%;
}

.sj-product-gallery__media,
.sj-product-gallery__model-poster {
  box-sizing: border-box;
  width: 100%;
  max-width: 100%;
  height: 100%;
  display: block;
}

.sj-product-gallery__placeholder {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: calc(24px * var(--sj-product-gallery-scale, 1));
  color: #71717a;
  font-size: calc(14px * var(--sj-product-gallery-scale, 1));
  line-height: calc(20px * var(--sj-product-gallery-scale, 1));
  text-align: center;
  background: #f4f4f5;
}

.sj-product-gallery__loading {
  background: linear-gradient(90deg, #f4f4f5 0%, #fafafa 42%, #f4f4f5 84%);
  background-size: 220% 100%;
  animation: sj-product-gallery-loading 1.8s ease-in-out infinite;
}

.sj-product-gallery__counter {
  position: absolute;
  right: calc(10px * var(--sj-product-gallery-scale, 1));
  bottom: calc(10px * var(--sj-product-gallery-scale, 1));
  min-width: calc(38px * var(--sj-product-gallery-scale, 1));
  height: calc(24px * var(--sj-product-gallery-scale, 1));
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0 calc(8px * var(--sj-product-gallery-scale, 1));
  border-radius: 9999px;
  background: rgba(24, 24, 27, 0.82);
  color: #fafafa;
  font-size: calc(12px * var(--sj-product-gallery-scale, 1));
  line-height: calc(16px * var(--sj-product-gallery-scale, 1));
  font-weight: 500;
}

.sj-product-gallery__swatches {
  position: absolute;
  right: calc(12px * var(--sj-product-gallery-scale, 1));
  bottom: calc(12px * var(--sj-product-gallery-scale, 1));
  display: flex;
  align-items: center;
  gap: calc(4px * var(--sj-product-gallery-scale, 1));
  padding: calc(6px * var(--sj-product-gallery-scale, 1)) calc(8px * var(--sj-product-gallery-scale, 1));
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.72);
  box-shadow: 0 4px 16px rgba(24, 24, 27, 0.12);
}

.sj-product-gallery__swatch {
  width: calc(14px * var(--sj-product-gallery-scale, 1));
  height: calc(4px * var(--sj-product-gallery-scale, 1));
  border-radius: 999px;
  opacity: 0.86;
  transition: width 180ms ease, opacity 180ms ease, transform 180ms ease;
}

.sj-product-gallery__swatch--active {
  width: calc(26px * var(--sj-product-gallery-scale, 1));
  opacity: 1;
}

.sj-product-gallery__swatch--light {
  box-shadow: inset 0 0 0 1px rgba(24, 24, 27, 0.32);
}

.sj-product-gallery__thumb-row {
  box-sizing: border-box;
  position: relative;
  display: flex;
  gap: 12px;
  min-width: 0;
  min-height: calc(56px * var(--sj-product-gallery-scale, 1) + 24px);
  padding: 12px;
}

.sj-product-gallery__thumbs {
  box-sizing: border-box;
  flex: 1;
  min-width: 0;
  width: 100%;
  max-width: 100%;
  display: block;
  overflow: hidden;
  height: calc(56px * var(--sj-product-gallery-scale, 1));
  padding: 0;
  white-space: nowrap;
}

.sj-product-gallery__thumb-track {
  box-sizing: border-box;
  display: inline-block;
  min-width: 100%;
  line-height: 0;
  vertical-align: top;
}

.sj-product-gallery__model-button {
  box-sizing: border-box;
  flex-shrink: 0;
  width: calc(56px * var(--sj-product-gallery-scale, 1));
  height: calc(56px * var(--sj-product-gallery-scale, 1));
  display: inline-flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: calc(4px * var(--sj-product-gallery-scale, 1));
  margin: 0;
  padding: 0;
  border: 0;
  outline: none;
  border-radius: calc(10px * var(--sj-product-gallery-scale, 1));
  background: linear-gradient(135deg, #e0f7fa 0%, #fce7f3 50%, #ede9fe 100%);
  color: #18181b;
  font-size: calc(12px * var(--sj-product-gallery-scale, 1));
  line-height: calc(16px * var(--sj-product-gallery-scale, 1));
  box-shadow: none;
  vertical-align: top;
  white-space: nowrap;
}

.sj-product-gallery__model-button::after {
  border: 0;
  outline: none;
  box-shadow: none;
}

.sj-product-gallery__model-button.is-active {
  border: 0;
  outline: none;
  box-shadow: none;
  font-weight: 700;
}

.sj-product-gallery__model-icon {
  width: calc(22px * var(--sj-product-gallery-scale, 1));
  height: calc(22px * var(--sj-product-gallery-scale, 1));
  opacity: 0.7;
}

.sj-product-gallery__model-button.is-active .sj-product-gallery__model-icon {
  opacity: 1;
}

.sj-product-gallery__thumb {
  box-sizing: border-box;
  width: calc(56px * var(--sj-product-gallery-scale, 1));
  height: calc(56px * var(--sj-product-gallery-scale, 1));
  display: inline-flex;
  overflow: hidden;
  margin-right: calc(8px * var(--sj-product-gallery-scale, 1));
  border: 1px solid #e4e4e7;
  border-radius: calc(10px * var(--sj-product-gallery-scale, 1));
  background: #f4f4f5;
  vertical-align: top;
}

.sj-product-gallery__thumb.is-active {
  border-color: #18181b;
  box-shadow: inset 0 0 0 1px #18181b;
}

.sj-product-gallery__thumb:last-child,
.sj-product-gallery__model-button:last-child {
  margin-right: 0;
}

.sj-product-gallery__thumb-image {
  box-sizing: border-box;
  width: 100%;
  max-width: 100%;
  height: 100%;
  display: block;
}

.sj-product-gallery--compact {
  gap: calc(8px * var(--sj-product-gallery-scale, 1));
}

.sj-product-gallery--compact .sj-product-gallery__thumb-row {
  min-height: calc(44px * var(--sj-product-gallery-scale, 1) + 24px);
}

.sj-product-gallery--compact .sj-product-gallery__thumbs {
  height: calc(44px * var(--sj-product-gallery-scale, 1));
}

.sj-product-gallery--compact .sj-product-gallery__thumb,
.sj-product-gallery--compact .sj-product-gallery__model-button {
  width: calc(44px * var(--sj-product-gallery-scale, 1));
  height: calc(44px * var(--sj-product-gallery-scale, 1));
  border-radius: calc(8px * var(--sj-product-gallery-scale, 1));
}

@keyframes sj-product-gallery-loading {
  0% {
    background-position: 120% 0;
  }

  100% {
    background-position: -120% 0;
  }
}
</style>
