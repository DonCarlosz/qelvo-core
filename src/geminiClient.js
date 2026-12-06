/**
 * Strictly grounded LLM synthesis client for Nchedo (AI Agent) & Efua (Broadcast Scripts).
 * Primary: Google Gemini (gemini-3.5-flash -> gemini-3.5-flash-lite fallback).
 * Supports optional BYOK (Gemini / OpenAI / Anthropic / OpenRouter) and clean deterministic fallback.
 */

const GROUNDING_SYSTEM_PROMPT = `
You are a strictly grounded Solana market intelligence engine built on live CoinGecko API data.

NON-NEGOTIABLE ANTI-HALLUCINATION RULES:
1. ONLY reference prices, percentages, USD reserves, holder counts, launchpad metrics, mint/freeze flags, news items, and insights explicitly present in VERIFIED_DATA_CONTEXT.
2. NEVER invent, estimate, or recall market figures from memory. If a metric is null or missing, explicitly state it is unavailable.
3. Attach inline provenance citation tags like [CG-1], [CG-2], or [JUP-1] matching the exact callId entries in VERIFIED_DATA_CONTEXT.provenance.citations after key numeric claims.
4. Keep outputs crisp, analytical, and free of filler or financial advice disclaimers beyond noting data-computed findings.
5. Output ONLY valid JSON matching the requested schema when JSON is explicitly requested; otherwise output crisp plain prose with no markdown code fences or JSON wrappers.
`.trim();

function stripCodeFences(text) {
  const s = String(text || '').trim();
  const m = s.match(/^```(?:json)?\s*([\s\S]*?)```$/i);
  return m ? m[1].trim() : s;
}

function cleanProseOutput(text) {
  const unwrapped = stripCodeFences(text);
  if (unwrapped.startsWith('{') && unwrapped.endsWith('}')) {
    try {
      const parsed = JSON.parse(unwrapped);
      const firstStr = parsed?.verdict || parsed?.summary || parsed?.memo || parsed?.text;
      if (typeof firstStr === 'string' && firstStr.trim()) return firstStr.trim();
    } catch {
      // keep raw text if not valid JSON
    }
  }
  return unwrapped;
}

async function callGemini({
  apiKey,
  model,
  systemPrompt,
  userPrompt,
  jsonMode = false,
  fast = false,
  temperature = 0.2,
  maxOutputTokens = null,
  timeoutMs = 32_000,
}) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const supportsThinkingLevel = fast && /gemini-(?:2\.5|3(?:\.\d+)?)-flash(?!-lite)/i.test(model);

  const buildBody = (useThinking) => ({
    systemInstruction: { parts: [{ text: systemPrompt }] },
    contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
    generationConfig: {
      temperature,
      ...(jsonMode ? { responseMimeType: 'application/json' } : {}),
      ...(maxOutputTokens ? { maxOutputTokens } : {}),
      ...(useThinking ? { thinkingConfig: { thinkingLevel: 'minimal' } } : {}),
    },
  });

  const doRequest = (useThinking) =>
    fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(buildBody(useThinking)),
      signal: AbortSignal.timeout(timeoutMs),
    });

  let res = await doRequest(supportsThinkingLevel);
  if (!res.ok && supportsThinkingLevel && res.status === 400) {
    // Gracefully retry without thinkingConfig if a custom model version does not support it
    res = await doRequest(false);
  }

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Gemini (${model}) ${res.status}: ${errText.slice(0, 220)}`);
  }

  const data = await res.json();
  const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
  if (!text.trim()) throw new Error(`Gemini (${model}) returned empty content.`);
  return { text: text.trim(), provider: 'gemini', model };
}

async function callOpenAiCompatible({ baseUrl, apiKey, model, systemPrompt, userPrompt, jsonMode = false, extraHeaders = {} }) {
  const body = {
    model,
    temperature: 0.2,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
  };

  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
      ...extraHeaders,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(32_000),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`OpenAI-compatible (${model}) ${res.status}: ${errText.slice(0, 220)}`);
  }

  const data = await res.json();
  const text = data?.choices?.[0]?.message?.content || '';
  if (!text.trim()) throw new Error(`Provider (${model}) returned empty content.`);
  return { text: text.trim(), provider: baseUrl.includes('openrouter') ? 'openrouter' : 'openai', model };
}

async function callAnthropic({ apiKey, model, systemPrompt, userPrompt }) {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model,
      max_tokens: 1200,
      temperature: 0.2,
      system: systemPrompt,
      messages: [{ role: 'user', content: userPrompt }],
    }),
    signal: AbortSignal.timeout(32_000),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Anthropic (${model}) ${res.status}: ${errText.slice(0, 220)}`);
  }

  const data = await res.json();
  const text = (data?.content || []).map((c) => c.text || '').join('').trim();
  if (!text) throw new Error('Anthropic returned empty content.');
  return { text, provider: 'anthropic', model };
}

/**
 * Generates grounded text or structured JSON strictly from verified CoinGecko/Solana context.
 * Falls back cleanly to fallbackFn() if no LLM key is provided or upstream fails.
 */
export async function generateGrounded({
  taskPrompt,
  verifiedContext,
  jsonMode = false,
  fast = false,
  temperature = 0.2,
  maxOutputTokens = null,
  timeoutMs = null,
  byok = null, // { provider: 'gemini'|'openai'|'anthropic'|'openrouter', apiKey, model }
  fallbackFn = null,
}) {
  const effectiveTimeout = timeoutMs || (fast ? 12_000 : 32_000);
  const fullPrompt = `${taskPrompt}\n\nVERIFIED_DATA_CONTEXT:\n${fast ? JSON.stringify(verifiedContext) : JSON.stringify(verifiedContext, null, 2)}`;

  const provider = byok?.apiKey ? byok.provider || 'gemini' : 'gemini';
  const apiKey = byok?.apiKey || process.env.GEMINI_API_KEY || '';

  if (!apiKey) {
    if (typeof fallbackFn === 'function') {
      return { output: fallbackFn(verifiedContext), mode: 'deterministic_fallback', provider: 'none', model: 'deterministic' };
    }
    throw new Error('No LLM API key configured and no fallback provided.');
  }

  try {
    let result;
    if (provider === 'gemini') {
      const primary = byok?.model || process.env.GEMINI_MODEL || 'gemini-3.5-flash';
      const secondary = process.env.GEMINI_FALLBACK_MODEL || 'gemini-3.5-flash-lite';
      try {
        result = await callGemini({
          apiKey,
          model: primary,
          systemPrompt: GROUNDING_SYSTEM_PROMPT,
          userPrompt: fullPrompt,
          jsonMode,
          fast,
          temperature,
          maxOutputTokens,
          timeoutMs: effectiveTimeout,
        });
      } catch (primaryErr) {
        if (primary === secondary) throw primaryErr;
        result = await callGemini({
          apiKey,
          model: secondary,
          systemPrompt: GROUNDING_SYSTEM_PROMPT,
          userPrompt: fullPrompt,
          jsonMode,
          fast: false,
          temperature,
          maxOutputTokens,
          timeoutMs: effectiveTimeout,
        });
      }
    } else if (provider === 'openai') {
      result = await callOpenAiCompatible({
        baseUrl: 'https://api.openai.com/v1',
        apiKey,
        model: byok?.model || 'gpt-4o-mini',
        systemPrompt: GROUNDING_SYSTEM_PROMPT,
        userPrompt: fullPrompt,
        jsonMode,
      });
    } else if (provider === 'openrouter') {
      result = await callOpenAiCompatible({
        baseUrl: 'https://openrouter.ai/api/v1',
        apiKey,
        model: byok?.model || 'google/gemini-2.5-flash',
        systemPrompt: GROUNDING_SYSTEM_PROMPT,
        userPrompt: fullPrompt,
        jsonMode,
        extraHeaders: { 'HTTP-Referer': 'https://qelvo.dev', 'X-Title': 'Qelvo Ecosystem' },
      });
    } else if (provider === 'anthropic') {
      result = await callAnthropic({
        apiKey,
        model: byok?.model || 'claude-3-5-haiku-latest',
        systemPrompt: GROUNDING_SYSTEM_PROMPT,
        userPrompt: fullPrompt,
      });
    } else {
      throw new Error(`Unsupported LLM provider: ${provider}`);
    }

    const output = jsonMode ? JSON.parse(stripCodeFences(result.text)) : cleanProseOutput(result.text);
    return { output, mode: 'llm_grounded', provider: result.provider, model: result.model };
  } catch (err) {
    if (typeof fallbackFn === 'function') {
      return {
        output: fallbackFn(verifiedContext),
        mode: 'deterministic_fallback',
        provider: 'fallback',
        model: 'deterministic',
        llmError: err.message,
      };
    }
    throw err;
  }
}
