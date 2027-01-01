<script>
import { refreshCurrentUser, syncAuthState } from './stores/auth';

export default {
  onLaunch() {
    syncAuthState();
  },
  onShow() {
    const state = syncAuthState();
    if (state.token && !state.loading) refreshCurrentUser().catch(() => {});
  },
};
</script>

<style lang="scss" src="./styles/base.scss"></style>
