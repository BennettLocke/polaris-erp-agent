<template>
  <view class="queue" :style="{ paddingTop: top + 'px' }">
    <view class="title">{{ single ? titles[line] : "生产工单" }} · {{ pending }} 待办</view>
    <view v-if="!single" class="lines">
      <view
        v-for="item in tiles"
        :key="item.id"
        :class="['tile', { selected: line === item.id }]"
        @tap="choose(item.id, 'active')"
      >
        <text v-if="item.urgent" class="dot"></text>
        <view class="number">{{ item.pending }}</view>{{ item.label }}
      </view>
    </view>
    <view class="filters">
      <text
        v-for="item in filters"
        :key="item.id"
        :class="{ chosen: item.id === phase }"
        @tap="choose(line, item.id)"
        >{{ item.label }}</text
      >
    </view>
    <view v-if="error" class="empty" @tap="load(1)">{{ error }} · 点此重试</view>
    <view v-for="job in jobs" :key="job.key" class="job">
      <view class="bar">
        <text v-if="!single" :class="['badge', job.line]">{{ titles[job.line] }}</text>
        <text v-if="job.urgent" class="rush">加急</text>
        <text>{{ job.order_no || job.id }}</text><text class="state">{{ job.state }}</text>
      </view>
      <view class="main">
        <image
          v-if="job.artwork_url"
          mode="aspectFit"
          :src="job.artwork_url"
          @tap="preview(job.artwork_url)"
        />
        <view class="details">
          <view class="name"
            >{{ job.customer_name }} · {{ job.qty }}{{ job.line === "bag" ? " 个" : "" }}</view
          >
          <view>{{ job.bag_spec }} {{ job.bag_size || "" }}</view>
          <view v-if="job.color_name || job.craft"
            ><text v-if="job.color_hex" class="color" :style="{ background: job.color_hex }"></text
            >{{ job.color_name || "" }} {{ job.craft || "" }}</view
          >
          <view v-if="job.plate_no">网版 · {{ job.plate_no }}</view>
        </view>
      </view>
      <view v-if="job.note || designer" class="note">备注 · {{ job.note || "暂无备注" }}</view>
      <button v-if="job.artwork_url" class="view" @tap="preview(job.artwork_url)">查看高清稿</button>
      <button v-if="!designer && job.action" class="advance" :disabled="busy || loading" @tap="advance(job)">
        {{ job.action }}
      </button>
    </view>
    <view v-if="loading" class="empty">加载中…</view>
    <view v-else-if="!jobs.length && !error" class="empty">当前没有工单</view>
    <view v-else-if="more" class="empty" @tap="load(page + 1)">加载更多</view>
  </view>
</template>

<script>
import { request } from "../../api/request";
import { jobView, queueTiles, actionRequest } from "./queue.js";

export default {
  props: { center: { type: Object, required: true }, refresh: Number },
  data() {
    const single = this.center.scopes.length === 1;
    const capsule = uni.getMenuButtonBoundingClientRect?.();
    return {
      single,
      designer: this.center.role === "designer",
      top: (capsule?.bottom || 68) + 12,
      titles: { uv: "UV制作", tea: "包茶工单", bag: "提袋印刷" },
      line: single ? this.center.scopes[0] : "all",
      phase: "active",
      filters: [
        { id: "active", label: "待办" },
        { id: "waiting", label: "待处理" },
        { id: "printing", label: "进行中" },
        { id: "urgent", label: "仅看加急" },
        { id: "done", label: "已完成" },
        { id: "all", label: "全部" },
      ],
      jobs: [],
      page: 1,
      more: false,
      counts: [],
      error: "",
      busy: false,
      loading: false,
      sequence: 0,
    };
  },
  computed: {
    tiles() {
      return queueTiles(this.counts);
    },
    pending() {
      return this.tiles.find((item) => item.id === this.line)?.pending || 0;
    },
  },
  watch: {
    refresh() {
      this.load(1);
    },
  },
  mounted() {
    this.load(1);
  },
  methods: {
    choose(line, phase) {
      this.line = line;
      this.phase = phase;
      this.load(1);
    },
    preview(url) {
      uni.previewImage({ urls: [url], current: url });
    },
    async load(page) {
      const seq = ++this.sequence;
      if (page === 1) {
        this.jobs = [];
        this.more = false;
      }
      this.loading = true;
      this.error = "";
      try {
        const result = await request("/api/mini/workorders/summary", {
          data: { line: this.line, phase: this.phase, page },
        });
        if (seq !== this.sequence) return;
        this.jobs = this.jobs.concat(result.items.map(jobView));
        this.page = page;
        this.more = result.more;
        this.counts = result.counts;
      } catch (e) {
        if (seq === this.sequence) this.error = e.msg || "工单加载失败";
      } finally {
        if (seq === this.sequence) this.loading = false;
      }
    },
    async advance(job) {
      if (this.busy || this.designer) return;
      this.busy = true;
      try {
        const { url, data } = actionRequest(job);
        await request(url, { method: "POST", data });
        uni.showToast({ title: "进度已更新" });
      } catch (e) {
        uni.showToast({ title: e.msg || "更新失败", icon: "none" });
      } finally {
        this.busy = false;
        await this.load(1);
      }
    },
  },
};
</script>

<style scoped>
.queue {
  box-sizing: border-box;
  min-height: 100vh;
  background: #f6f6f3;
  padding: 0 24rpx calc(180rpx + env(safe-area-inset-bottom));
  color: #292825;
  font-size: 26rpx;
}
.title {
  font-size: 38rpx;
  font-weight: 700;
  margin-bottom: 26rpx;
}
.lines,
.filters,
.main,
.bar {
  display: flex;
  align-items: center;
  gap: 12rpx;
}
.tile,
.job {
  background: #fff;
  border-radius: 24rpx;
}
.tile {
  position: relative;
  flex: 1;
  text-align: center;
  padding: 24rpx 0;
  font-size: 24rpx;
}
.number {
  font-size: 42rpx;
  font-weight: 700;
  margin-bottom: 8rpx;
}
.selected,
.chosen {
  color: #c9352b;
  background: #fce8e4;
  font-weight: 600;
}
.dot,
.color {
  display: inline-block;
  border-radius: 50%;
  background: #c9352b;
}
.dot {
  position: absolute;
  top: 14rpx;
  right: 14rpx;
  width: 12rpx;
  height: 12rpx;
}
.color {
  width: 24rpx;
  height: 24rpx;
  margin-right: 10rpx;
}
.filters {
  justify-content: space-between;
  margin: 24rpx 0;
  gap: 2rpx;
  font-size: 24rpx;
}
.filters text {
  padding: 12rpx 10rpx;
  border-radius: 24rpx;
  white-space: nowrap;
}
.job {
  padding: 26rpx;
  margin-bottom: 20rpx;
  overflow-wrap: anywhere;
}
.bar {
  color: #75716c;
  font-size: 23rpx;
  flex-wrap: wrap;
}
.badge {
  border-radius: 10rpx;
  padding: 6rpx 12rpx;
}
.uv {
  color: #355b92;
  background: #edf4ff;
}
.tea {
  color: #336d4e;
  background: #eaf5ee;
}
.bag {
  color: #975317;
  background: #fdf1dc;
}
.rush {
  color: #c9352b;
  font-weight: 700;
}
.state {
  margin-left: auto;
}
.main {
  gap: 24rpx;
  margin-top: 22rpx;
  line-height: 1.75;
}
.main image {
  width: 164rpx;
  height: 164rpx;
  flex: none;
  border-radius: 14rpx;
  background: #fafafa;
}
.details {
  flex: 1;
  min-width: 0;
}
.name {
  font-size: 32rpx;
  font-weight: 700;
}
.note {
  margin-top: 20rpx;
  background: #f6f6f3;
  padding: 18rpx;
  border-radius: 14rpx;
}
.job button {
  margin-top: 22rpx;
  font-size: 29rpx;
  line-height: 88rpx;
  border-radius: 18rpx;
}
.job button:after {
  border: 0;
}
.advance {
  background: #c9352b;
  color: white;
}
.view {
  background: #fce8e4;
  color: #b93026;
}
.empty {
  text-align: center;
  color: #78716c;
  padding: 48rpx;
}
</style>
