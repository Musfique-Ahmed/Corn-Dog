import fs from 'fs';
import { ai, selectVisionRuntime } from '../ai/ollama';
import { config } from '../config';
import { log } from '../logger';

/**
 * The seam the test suite replaces.
 *
 * It is a function rather than a direct call so a test can put a stub in
 * its place. **The suite must not reach the network**: a test that
 * uploads an image would otherwise call the configured model runtime,
 * which for a Puku deployment means a live request against a real
 * account's quota — and a test that fails because a third-party service
 * is busy is a test that reports the wrong thing.
 *
 * The seam is deliberately narrow: it takes the image and the prompt and
 * returns the extracted text, exactly as the runtime does.
 */
export type VisionDescriber = (
  imageBase64: string,
  prompt: string,
  opts: { mime?: string }
) => Promise<string>;

let describer: VisionDescriber | null = null;

/**
 * Replaces the vision describer, returning a function that restores it.
 *
 * Used by the test suite. Passing `null` restores the real one.
 */
export function setVisionDescriber(next: VisionDescriber | null): () => void {
  const previous = describer;
  describer = next;
  return () => {
    describer = previous;
  };
}

/**
 * The prompt the vision model is given.
 *
 * The same prompt is used for both runtimes: it describes the task, and
 * the model identity is not part of it. A Puku deployment and a local
 * deployment therefore extract the same material.
 */
const VISION_PROMPT =
  'You are reading content from a medical study image (lecture slide, textbook page, diagram, or hand-written notes). ' +
  'Transcribe the visible text faithfully, preserve headings and bullet structure when visible, and add a brief one-sentence description of any diagrams. ' +
  'If the image is purely decorative with no readable text, say so explicitly. ' +
  'Do NOT add any clinical interpretation — only describe what is shown.';

/**
 * Reads an image and returns the extracted text.
 *
 * **Which runtime reads the image.** `config.visionBackend` decides.
 * `puku` sends the image to the Puku API; `local` reads it with the
 * local runtime's vision model. The default follows the chat backend,
 * so a Puku deployment reads images with Puku.
 *
 * **The fallback.** When Puku *refuses* the image — an unsupported
 * model, a content policy, a malformed payload — the local vision
 * model is asked instead. A refusal in the 4xx range is the case where
 * the local model can still answer.
 *
 * A timeout or a connection failure is **not** handed over: the
 * network is down, so the local call would fail for the same reason,
 * and trying it would turn one failure into two.
 *
 * **The failure is reported.** A vision failure returns an empty
 * string, so a resource ingested with a broken image looks like a
 * resource with no readable text. The fallback and the final failure
 * are both logged, so the gap is visible in the log rather than silent.
 */
export async function visionDescribe(imagePath: string, mime: string): Promise<string> {
  const buf = fs.readFileSync(imagePath);
  const base64 = buf.toString('base64');

  // The seam short-circuits the whole path, including the fallback, so
  // a test's stub is the only thing that runs.
  if (describer) {
    try {
      return (await describer(base64, VISION_PROMPT, { mime })) || '';
    } catch (err) {
      log.warn('vision describe failed', {
        err: err instanceof Error ? err.message : String(err),
      });
      return '';
    }
  }

  try {
    const text = await ai.analyzeImage(base64, VISION_PROMPT, { mime });
    return text || '';
  } catch (err) {
    const { isImageRefusal, describeVisionRefusal } = await import('../ai/puku');
    if (isImageRefusal(err)) {
      const reason = describeVisionRefusal(err);
      const local = selectVisionRuntime();
      const localModel =
        config.embedBackend === 'lmstudio'
          ? config.lmstudio.visionModel || config.lmstudio.chatModel
          : config.ollama.visionModel;
      log.warn('Puku refused the image — falling back to the local vision model', {
        reason,
        local_model: localModel,
      });
      try {
        const text = await local.analyzeImage(base64, VISION_PROMPT, { mime });
        if (text) return text;
        log.warn('the local vision model returned no text for the image', {
          local_model: localModel,
        });
        return '';
      } catch (localErr) {
        log.warn('the local vision fallback failed too', {
          err: localErr instanceof Error ? localErr.message : String(localErr),
          local_model: localModel,
        });
        return '';
      }
    }

    log.warn('vision describe failed', {
      err: err instanceof Error ? err.message : String(err),
    });
    return '';
  }
}

/**
 * Best-effort OCR fallback for images when the vision model is unavailable.
 * Returns empty string so the resource is still ingestable as "image with no extracted text".
 */
export async function ocrImageFallback(_imagePath: string): Promise<string> {
  // No external OCR dependency; visionDescribe covers the supported path.
  return '';
}
