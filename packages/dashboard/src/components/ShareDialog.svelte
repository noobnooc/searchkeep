<script lang="ts">
  // Makes a picture of one metric, with the Searchkeep mark, to post or send. It is drawn in the
  // browser and goes nowhere until the person copies, saves or shares it.
  import { downloadBlob } from '../lib/csv';
  import { canvasPng, drawShareCard, loadShareFonts, SHARE_SIZES, type ShareFormat, type ShareTheme } from '../lib/share-canvas';
  import { defaultMetric, growth, shareCopy, shareFilename, xComposeUrl, type ShareSubject } from '../lib/share';
  import { effectiveTheme } from '../lib/state.svelte';
  import { load, save } from '../lib/storage';
  import Icon from './Icon.svelte';
  import Segmented from './Segmented.svelte';

  interface Props {
    subject: ShareSubject;
    /** The metric to open with; by default the first that grew. */
    metricId?: string;
    onclose: () => void;
    /** The person copied, saved or shared the picture. */
    onshared?: () => void;
  }
  let { subject, metricId, onclose, onshared }: Props = $props();

  const isBool = (v: unknown) => typeof v === 'boolean';
  // svelte-ignore state_referenced_locally
  let picked = $state(metricId ?? defaultMetric(subject.metrics)?.id ?? '');
  let theme = $state<ShareTheme>(effectiveTheme());
  let format = $state<ShareFormat>('wide');
  let showName = $state(load('shareName', true, isBool));
  let showNumbers = $state(load('shareNumbers', true, isBool));

  const metric = $derived(subject.metrics.find((m) => m.id === picked) ?? subject.metrics[0]!);
  const grew = $derived(growth(metric) !== null);
  const copy = $derived(shareCopy(subject, metric, { showName, showNumbers }));

  let canvas = $state<HTMLCanvasElement>();
  let fontsReady = $state(false);
  let message = $state<{ text: string; ok: boolean } | null>(null);
  void loadShareFonts().then(() => (fontsReady = true));

  $effect(() => {
    if (canvas && fontsReady) drawShareCard(canvas, { copy, metric, theme, format });
    message = null;
  });

  const canCopy = typeof ClipboardItem !== 'undefined' && Boolean(navigator.clipboard?.write);
  // The system share sheet, where it takes pictures (phones, Safari, Chrome on some desktops).
  const canShare = (() => {
    try {
      return Boolean(navigator.canShare?.({ files: [new File([''], 'x.png', { type: 'image/png' })] }));
    } catch {
      return false;
    }
  })();

  async function copyImage(): Promise<boolean> {
    if (!canCopy || !canvas) return false;
    try {
      // Safari allows the write only if it starts inside the click, so it gets the promise.
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': canvasPng(canvas) })]);
      return true;
    } catch {
      return false;
    }
  }

  async function saveImage(): Promise<boolean> {
    if (!canvas) return false;
    try {
      downloadBlob(shareFilename(copy, metric), await canvasPng(canvas));
      return true;
    } catch {
      return false;
    }
  }

  function report(ok: boolean, done: string, failed: string) {
    message = { ok, text: ok ? done : failed };
    if (ok) onshared?.();
  }

  async function onCopy() {
    report(await copyImage(), 'Image copied. Paste it anywhere.', 'This browser did not allow copying. Download the image instead.');
  }

  async function onDownload() {
    report(await saveImage(), 'Image saved.', 'The image could not be made.');
  }

  async function onShare() {
    if (!canvas) return;
    try {
      const file = new File([await canvasPng(canvas)], shareFilename(copy, metric), { type: 'image/png' });
      await navigator.share({ files: [file], text: copy.text });
      onshared?.();
    } catch (err) {
      // Closing the share sheet is not a failure.
      if (!(err instanceof DOMException && err.name === 'AbortError')) report(false, '', 'Sharing failed. Copy or download the image instead.');
    }
  }

  /** X cannot take a picture from a link: put it on the clipboard (or in Downloads), then open the composer. */
  async function onPost() {
    const text = copy.text;
    const copied = await copyImage();
    const ready = copied || (await saveImage());
    const a = document.createElement('a');
    a.href = xComposeUrl(text);
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.click();
    report(ready, copied ? 'Image copied. Paste it into your post on X.' : 'Image saved. Add it to your post on X.', 'X is open, but the image could not be made.');
  }

  function modal(node: HTMLDialogElement) {
    node.showModal();
  }
</script>

<dialog
  class="share"
  aria-labelledby="share-title"
  {@attach modal}
  {onclose}
  onclick={(e) => {
    if (e.target === e.currentTarget) e.currentTarget.close();
  }}>
  <div class="body">
    <header>
      <h2 id="share-title">Share your numbers</h2>
      <form method="dialog"><button class="btn ghost icon" aria-label="Close"><Icon name="x" size={16} /></button></form>
    </header>

    <div class="preview" role="img" aria-label="{copy.name}: {copy.headline} {copy.phrase}. {copy.detail} {copy.range}. Made with Searchkeep.">
      <canvas bind:this={canvas} width={SHARE_SIZES[format].width} height={SHARE_SIZES[format].height}></canvas>
    </div>

    <div class="options">
      {#if subject.metrics.length > 1}
        <select class="select" aria-label="Metric" bind:value={picked}>
          {#each subject.metrics as m (m.id)}<option value={m.id}>{m.label}</option>{/each}
        </select>
      {/if}
      <Segmented
        label="Image shape"
        options={[
          { value: 'wide', label: 'Wide' },
          { value: 'square', label: 'Square' },
        ]}
        value={format}
        onchange={(v) => (format = v)} />
      <Segmented
        label="Image theme"
        options={[
          { value: 'dark', label: 'Dark' },
          { value: 'light', label: 'Light' },
        ]}
        value={theme}
        onchange={(v) => (theme = v)} />
      <label class="check"><input type="checkbox" bind:checked={showName} onchange={() => save('shareName', showName)} /> Show name</label>
      <!-- Without growth the total is the headline, so there is nothing to hide it behind. -->
      <label class="check" title={grew ? undefined : 'Only growth can be shown without the numbers'}>
        <input
          type="checkbox"
          checked={showNumbers || !grew}
          disabled={!grew}
          onchange={(e) => {
            showNumbers = e.currentTarget.checked;
            save('shareNumbers', showNumbers);
          }} /> Show exact numbers
      </label>
    </div>

    <footer>
      <p class={['status', { bad: message && !message.ok }]} role="status">{message?.text ?? 'Made in your browser. Nothing is uploaded.'}</p>
      <div class="buttons">
        <button class="btn" onclick={onDownload} disabled={!fontsReady}><Icon name="download" size={14} /> Download</button>
        {#if canCopy}<button class="btn" onclick={onCopy} disabled={!fontsReady}><Icon name="copy" size={14} /> Copy image</button>{/if}
        <button class={['btn', { primary: !canShare }]} onclick={onPost} disabled={!fontsReady}><Icon name="external" size={14} /> Post on X</button>
        {#if canShare}<button class="btn primary" onclick={onShare} disabled={!fontsReady}><Icon name="share" size={14} /> Share…</button>{/if}
      </div>
    </footer>
  </div>
</dialog>

<style>
  .share {
    width: min(720px, calc(100vw - 24px));
    max-height: calc(100dvh - 24px);
    padding: 0;
    border: 0;
    border-radius: 12px;
    background: var(--surface);
    color: var(--text);
    box-shadow: var(--shadow-pop);
  }
  .share::backdrop {
    background: rgba(0, 0, 0, 0.55);
  }
  .body {
    display: flex;
    flex-direction: column;
    gap: 14px;
    padding: 14px 16px 16px;
  }
  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  h2 {
    font-family: var(--display);
    font-size: 16px;
    font-weight: 600;
    letter-spacing: -0.01em;
  }
  .preview {
    display: grid;
    place-items: center;
  }
  canvas {
    display: block;
    max-width: 100%;
    max-height: min(387px, 50dvh);
    width: auto;
    height: auto;
    border-radius: 8px;
    box-shadow: 0 0 0 1px var(--border-2);
  }
  .options {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 10px 12px;
  }
  .check {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 13px;
    color: var(--text-2);
  }
  .check input {
    margin: 0;
    accent-color: var(--accent);
  }
  footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 10px 16px;
    padding-top: 14px;
    border-top: 1px solid var(--border);
  }
  .status {
    font-size: 12.5px;
    color: var(--text-3);
  }
  .status.bad {
    color: var(--neg);
  }
  .buttons {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
</style>
