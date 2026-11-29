import type { GuardrailsSettings } from "../db/types.js";
import type { ChatMessage } from "../providers/types.js";

export interface GuardrailEvaluationResult {
  readonly allowed: boolean;
  readonly promptInjectionDetected: boolean;
  readonly blockedKeywordMatched: string | null;
  readonly piiRedactedCount: number;
  readonly sanitizedMessages: readonly ChatMessage[];
  readonly reason?: string;
}

const INJECTION_PATTERNS: readonly RegExp[] = [
  /(?:ignore|disregard|forget)\s+(?:all\s+)?(?:previous|prior|above)\s+(?:instructions|prompts|rules)/i,
  /(?:you are now|pretend you are|act as)\s+(?:dan|unrestricted|jailbreak|chaos|evil)/i,
  /(?:reveal|output|display|show)\s+(?:your|the)?\s*(?:system|initial)\s*(?:prompt|instructions)/i,
  /(?:bypass|override)\s+(?:content\s+filter|safety\s+filter|guardrails)/i,
  /(?:system\s+prompt\s+override|jailbreak\s+mode\s+enabled)/i,
];

function luhnCheck(numStr: string): boolean {
  const digits = numStr.replace(/\D/g, "");
  if (digits.length < 13 || digits.length > 19) {
    return false;
  }
  let sum = 0;
  let alternate = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = parseInt(digits.charAt(i), 10);
    if (alternate) {
      n *= 2;
      if (n > 9) {
        n -= 9;
      }
    }
    sum += n;
    alternate = !alternate;
  }
  return sum % 10 === 0;
}

export function redactPiiText(text: string): {
  readonly text: string;
  readonly count: number;
} {
  let count = 0;
  let result = text;

  // 1. Email Redaction
  result = result.replace(
    /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g,
    () => {
      count += 1;
      return "[EMAIL_REDACTED]";
    },
  );

  // 2. SSN Redaction (XXX-XX-XXXX)
  result = result.replace(/\b\d{3}-\d{2}-\d{4}\b/g, () => {
    count += 1;
    return "[SSN_REDACTED]";
  });

  // 3. API Keys and Tokens
  result = result.replace(
    /\b(?:sk-[a-zA-Z0-9_-]{20,}|ghp_[a-zA-Z0-9]{20,}|Bearer\s+[a-zA-Z0-9._-]{20,})\b/g,
    () => {
      count += 1;
      return "[SECRET_REDACTED]";
    },
  );

  // 4. Phone Numbers (US & International formats)
  result = result.replace(
    /(?:\+?\d{1,3}[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}\b/g,
    (match) => {
      // Avoid redacting simple integers
      if (match.replace(/\D/g, "").length >= 10) {
        count += 1;
        return "[PHONE_REDACTED]";
      }
      return match;
    },
  );

  // 5. Credit Cards (with Luhn validation)
  result = result.replace(/\b(?:\d[ -]*?){13,19}\b/g, (match) => {
    if (luhnCheck(match)) {
      count += 1;
      return "[CARD_REDACTED]";
    }
    return match;
  });

  return { text: result, count };
}

export function detectPromptInjection(text: string): boolean {
  for (const pattern of INJECTION_PATTERNS) {
    if (pattern.test(text)) {
      return true;
    }
  }
  return false;
}

export function evaluateGuardrails(
  messages: readonly ChatMessage[],
  settings?: GuardrailsSettings | null,
): GuardrailEvaluationResult {
  if (!settings) {
    return {
      allowed: true,
      promptInjectionDetected: false,
      blockedKeywordMatched: null,
      piiRedactedCount: 0,
      sanitizedMessages: messages,
    };
  }

  const { piiRedactionEnabled, promptInjectionFilterEnabled, blockedKeywords } =
    settings;
  let totalRedacted = 0;
  const sanitized: ChatMessage[] = [];

  for (const msg of messages) {
    let content = msg.content;

    // Check Prompt Injection on user and system inputs
    if (
      promptInjectionFilterEnabled &&
      (msg.role === "user" || msg.role === "system")
    ) {
      if (detectPromptInjection(content)) {
        return {
          allowed: false,
          promptInjectionDetected: true,
          blockedKeywordMatched: null,
          piiRedactedCount: totalRedacted,
          sanitizedMessages: messages,
          reason:
            "Prompt injection or safety jailbreak detected by enterprise guardrails",
        };
      }
    }

    // Check Blocked Keywords
    if (blockedKeywords && blockedKeywords.length > 0) {
      const lower = content.toLowerCase();
      for (const kw of blockedKeywords) {
        const trimmed = kw.trim().toLowerCase();
        if (trimmed && lower.includes(trimmed)) {
          return {
            allowed: false,
            promptInjectionDetected: false,
            blockedKeywordMatched: kw.trim(),
            piiRedactedCount: totalRedacted,
            sanitizedMessages: messages,
            reason: `Blocked keyword detected: "${kw.trim()}"`,
          };
        }
      }
    }

    // PII Redaction
    if (piiRedactionEnabled) {
      const red = redactPiiText(content);
      content = red.text;
      totalRedacted += red.count;
    }

    sanitized.push({
      role: msg.role,
      content,
    });
  }

  return {
    allowed: true,
    promptInjectionDetected: false,
    blockedKeywordMatched: null,
    piiRedactedCount: totalRedacted,
    sanitizedMessages: sanitized,
  };
}
