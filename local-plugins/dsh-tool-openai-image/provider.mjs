/** Shared image provider used by Agent tools and explicitly submitted workbench requests. */
import { apiErrorMessage, buildEndpoint, buildRequestBody, buildWanRequestBody, decodeBase64Payload, downloadImage,
  extractImageCandidates, extractWanImageCandidates, normalizedMediaType, readLimitedResponse } from './core.mjs'

/** Stable failures callers can localize without exposing credentials or provider response bodies. */
export class ImageProviderError extends Error {
  /** @param {string} code - Failure identity. @param {object} options - Optional cause. */
  constructor(code, options) { super(options?.message ?? ({ IMAGE_MODEL_INVALID: 'Image model is not configured', IMAGE_REFERENCE_INVALID: 'Invalid reference image', IMAGE_KEY_MISSING: 'Image generation credential is not configured', IMAGE_PROVIDER_REJECTED: 'Image provider rejected the request', IMAGE_RESPONSE_INVALID: 'Image provider returned an invalid response', IMAGE_CANCELLED: 'Image request was cancelled; check provider usage before retrying', IMAGE_TIMEOUT: 'Image request timed out; check provider usage before retrying', IMAGE_REQUEST_FAILED: 'Image request failed; check connectivity and provider settings' })[code] ?? code, options); this.code = code; this.name = 'ImageProviderError' }
}

/**
 * Own bounded requests against the current configured image models.
 * @param {object} dependencies - Configuration, credential and HTTP providers.
 * @returns {object} Model inventory, generation, and awaited shutdown.
 */
export function createImageProvider({ configuration, credential, request = fetch }) {
  const initial = configuration()
  buildEndpoint(initial.baseURL, initial.endpoint)
  buildEndpoint(initial.baseURL, initial.editEndpoint)
  buildEndpoint(initial.wanBaseURL, '/services/aigc/multimodal-generation/generation')
  const closing = new AbortController(), pending = new Set()
  const describe = () => {
    const config = configuration()
    return { models: [...config.models], defaultModel: config.defaultModel }
  }
  const generate = async (args, { references = [], signal } = {}) => {
    const operation = (async () => {
      const config = configuration(), model = args.model ?? config.defaultModel
      if (!config.models.includes(model)) throw new ImageProviderError('IMAGE_MODEL_INVALID')
      const wan = model === 'dashscope/wan2.7-image-pro'
      if (!wan && model.startsWith('dashscope/')) throw new ImageProviderError('IMAGE_MODEL_INVALID')
      if (references.length > 1) throw new ImageProviderError('IMAGE_REFERENCE_INVALID')
      for (const ref of references) {
        if (!(ref.data instanceof Uint8Array) || ref.data.length > config.maxImageBytes
          || !['image/png', 'image/jpeg', 'image/webp'].includes(normalizedMediaType(ref.data, ref.mediaType))) throw new ImageProviderError('IMAGE_REFERENCE_INVALID')
      }
      const key = await credential(wan ? config.wanApiKeyEnv : config.apiKeyEnv)
      if (!key) throw new ImageProviderError('IMAGE_KEY_MISSING')
      const timeout = AbortSignal.timeout(config.timeoutMs)
      const combined = AbortSignal.any([closing.signal, timeout, ...(signal ? [signal] : [])])
      combined.throwIfAborted()
      const payloadBody = wan ? buildWanRequestBody(args, config) : buildRequestBody({ ...args, model }, config)
      let endpoint = buildEndpoint(wan ? config.wanBaseURL : config.baseURL,
        wan ? '/services/aigc/multimodal-generation/generation' : references.length ? config.editEndpoint : config.endpoint)
      let body, headers = { Authorization: `Bearer ${key}`, Accept: 'application/json' }
      if (references.length && !wan) {
        body = new FormData()
        for (const [field, value] of Object.entries(payloadBody)) body.set(field, String(value))
        const ref = references[0]
        body.set('image', new Blob([ref.data], { type: ref.mediaType }), ref.mediaType === 'image/jpeg' ? 'reference.jpg' : ref.mediaType === 'image/webp' ? 'reference.webp' : 'reference.png')
      } else {
        if (references.length) payloadBody.input.messages[0].content.unshift({ image: `data:${references[0].mediaType};base64,${Buffer.from(references[0].data).toString('base64')}` })
        body = JSON.stringify(payloadBody); headers['Content-Type'] = 'application/json'
      }
      try {
        const response = await request(endpoint, { method: 'POST', headers, body, signal: combined })
        const maximum = Math.ceil(config.maxImageBytes * 4 / 3) * (wan ? payloadBody.parameters.n : payloadBody.n) + Math.min(config.maxImageBytes, 1024 * 1024)
        const text = (await readLimitedResponse(response, maximum)).toString('utf8')
        let payload
        try { payload = JSON.parse(text) }
        catch (error) { throw new ImageProviderError('IMAGE_RESPONSE_INVALID', { cause: error }) }
        if (!response.ok) throw new ImageProviderError('IMAGE_PROVIDER_REJECTED', { message:apiErrorMessage(response.status,payload,response.headers.get('x-request-id')??response.headers.get('request-id')) })
        const candidates = wan ? extractWanImageCandidates(payload) : extractImageCandidates(payload)
        if (candidates.length > (wan ? payloadBody.parameters.n : payloadBody.n)) throw new ImageProviderError('IMAGE_RESPONSE_INVALID')
        const images = []
        for (const candidate of candidates) {
          combined.throwIfAborted()
          const acquired = candidate.kind === 'base64' ? decodeBase64Payload(candidate.value, config.maxImageBytes)
            : await downloadImage(candidate.value, { signal: combined, maxBytes: config.maxImageBytes })
          images.push({ data: acquired.data, mediaType: normalizedMediaType(acquired.data, acquired.declaredMediaType),
            ...(candidate.revisedPrompt ? { revisedPrompt: candidate.revisedPrompt } : {}) })
        }
        combined.throwIfAborted()
        return { model, images, ...(Number.isInteger(payload.created) ? { created: payload.created } : {}),
          ...(payload.usage === undefined ? {} : { usage: payload.usage }) }
      } catch (error) {
        if (signal?.aborted || closing.signal.aborted) throw new ImageProviderError('IMAGE_CANCELLED', { cause: error })
        if (timeout.aborted) throw new ImageProviderError('IMAGE_TIMEOUT', { cause: error })
        if (error instanceof ImageProviderError) throw error
        throw new ImageProviderError('IMAGE_REQUEST_FAILED', { cause: error })
      }
    })()
    pending.add(operation)
    try { return await operation } finally { pending.delete(operation) }
  }
  return { describe, generate, async dispose() { closing.abort(); await Promise.allSettled([...pending]) } }
}
