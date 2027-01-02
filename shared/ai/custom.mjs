import { COMPATIBLE_MODEL_CATALOGUE, GENERIC_REASONING_LADDER, PLAIN_ATTEMPTS, rejectsCompatibleParameter } from './compatibleBody.mjs';
import { DEFAULT_OPENAI_MODEL } from './openai.mjs';

// shared/ai/custom.mjs
// Any other OpenAI-compatible endpoint (a relay, a local server, a provider without an adapter).
// It claims no host: inference falls back to it. Nothing is known about the endpoint, so
// segmentation walks the generic ladder in REASONING_SUPPRESSION_ATTEMPTS and the other asks send
// no reasoning parameter at all.

// LM Studio and other minimal OpenAI-compatible layers refuse JSON mode with a wording the shared
// detector does not know ("'response_format.type' must be 'json_schema' or 'text'"; its JSON mode
// speaks json_schema and text only, never json_object [LMStudio·structured-output]), so the
// transport's built-in fallback never fired and every schema-carrying ask failed with a 400 before
// reaching the model. For the two format knobs, a 400/422 that only names the format is taken as
// "this endpoint does not speak JSON mode": sendOpenAICompatibleRequest retries the same request
// without response_format and remembers the drop per endpoint and model, and the schema-less asks
// still carry their answer in plain JSON the Sanitizer validates. Every other knob keeps the
// shared check, so auth, quota, context-length and unloaded-model errors surface as they came, and
// the reasoning ladder still descends only when one of its own knobs is rejected.
const FORMAT_KNOBS = new Set(['response_format', 'json_schema']);
const FORMAT_REJECTION = /response[\s_-]?format|json[\s_-]?(?:object|schema)|structured[\s_-]?output|grammar/i;
const RATE_LIMITED = /rate.?limit|concurrency|quota/i;

const rejectedParameter = (status, errorBody, knob) => {
    const text = String(errorBody ?? '');
    return rejectsCompatibleParameter(status, text, knob)
        || (FORMAT_KNOBS.has(knob)
            && (status === 400 || status === 422)
            && !RATE_LIMITED.test(text)
            && FORMAT_REJECTION.test(text));
};

/** @type {import('./providerRegistry.mjs').AiAdapter} */
export const customAdapter = {
    id: 'custom',
    label: '',
    protocol: 'openai',
    hosts: [],
    endpoints: [{ id: 'default', baseUrl: '' }],
    // Some relays forward OpenAI's own models, so a blank model means OpenAI's default here too.
    defaultModel: DEFAULT_OPENAI_MODEL,
    temperature: { min: 0, max: 2 },
    stream: true,
    tokenField: 'max_tokens',
    attempts(task) {
        return task === 'segmentation' ? GENERIC_REASONING_LADDER : PLAIN_ATTEMPTS;
    },
    responseFormat: () => ({ type: 'json_object' }),
    rejectedParameter,
    models: COMPATIBLE_MODEL_CATALOGUE,
};
