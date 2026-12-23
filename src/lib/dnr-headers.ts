const RULE_ID_BASE = 2000;
let nextRuleOffset = 0;

function extractOrigin(referer: string): string | undefined {
  try {
    const parsed = new URL(referer);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.origin;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export async function clearAllSessionHeaderRules(): Promise<void> {
  try {
    const existing = await chrome.declarativeNetRequest.getSessionRules();
    const ids = existing.map((r) => r.id);
    if (ids.length > 0) {
      await chrome.declarativeNetRequest.updateSessionRules({
        removeRuleIds: ids,
      });
    }
  } catch {
    // Ignore if unavailable during tests or startup
  }
}

/**
 * Register a temporary declarativeNetRequest session rule that injects
 * Referer (and Origin) ONLY for extension-initiated requests (tabIds: [-1]).
 */
export async function registerRefererRule(options: {
  domains: string[];
  referer?: string;
}): Promise<number | null> {
  const referer = options.referer?.trim();
  if (!referer || !/^https?:\/\//i.test(referer)) {
    return null;
  }

  const domains = [...new Set(options.domains.filter(Boolean))];
  if (domains.length === 0) {
    return null;
  }

  const requestHeaders: chrome.declarativeNetRequest.ModifyHeaderInfo[] = [
    {
      header: "Referer",
      operation: chrome.declarativeNetRequest.HeaderOperation.SET,
      value: referer,
    },
  ];

  const origin = extractOrigin(referer);
  if (origin) {
    requestHeaders.push({
      header: "Origin",
      operation: chrome.declarativeNetRequest.HeaderOperation.SET,
      value: origin,
    });
  }

  const ruleId = RULE_ID_BASE + (nextRuleOffset++ % 8000);

  const rule: chrome.declarativeNetRequest.Rule = {
    id: ruleId,
    priority: 1,
    action: {
      type: chrome.declarativeNetRequest.RuleActionType.MODIFY_HEADERS,
      requestHeaders,
    },
    condition: {
      requestDomains: domains,
      tabIds: [-1],
      resourceTypes: [
        chrome.declarativeNetRequest.ResourceType.XMLHTTPREQUEST,
        chrome.declarativeNetRequest.ResourceType.OTHER,
        chrome.declarativeNetRequest.ResourceType.MEDIA,
        chrome.declarativeNetRequest.ResourceType.MAIN_FRAME,
        chrome.declarativeNetRequest.ResourceType.SUB_FRAME,
      ],
    },
  };

  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [ruleId],
    addRules: [rule],
  });

  return ruleId;
}

export async function removeRefererRule(ruleId: number | null): Promise<void> {
  if (ruleId === null) return;
  try {
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [ruleId],
    });
  } catch {
    // Ignore if rule already removed
  }
}
