<script lang="ts">
  import { shareable, type ShareSubject } from '../lib/share';
  import Icon from './Icon.svelte';
  import ShareDialog from './ShareDialog.svelte';

  interface Props {
    /** null while loading; the button waits for something to share. */
    subject: ShareSubject | null;
  }
  let { subject }: Props = $props();
  let open = $state(false);
  const ready = $derived.by(() => {
    if (!subject) return null;
    const metrics = shareable(subject.metrics);
    return metrics.length ? { ...subject, metrics } : null;
  });
</script>

<button class="btn" aria-haspopup="dialog" disabled={!ready} onclick={() => (open = true)}><Icon name="share" size={14} /> Share</button>
{#if open && ready}<ShareDialog subject={ready} onclose={() => (open = false)} />{/if}
