export class NoPageError extends Error {
  constructor(message = 'ChatGPT page not found') {
    super(message);
    this.name = 'NoPageError';
  }
}

export class ScrapeError extends Error {
  constructor(message = 'Failed to scrape response') {
    super(message);
    this.name = 'ScrapeError';
  }
}

export class LoginRequiredError extends Error {
  constructor(message = 'User not logged in') {
    super(message);
    this.name = 'LoginRequiredError';
  }
}

export class SessionInvalidError extends Error {
  constructor(message = 'Session is invalid or expired') {
    super(message);
    this.name = 'SessionInvalidError';
  }
}

// The previous submission may have reached the service; do not replay it.
export class SubmissionUncertainError extends Error {
  constructor(message = 'Browser submission outcome is uncertain') {
    super(message);
    this.name = 'SubmissionUncertainError';
  }
}

export class ResponseTimeoutError extends Error {
  constructor() {
    super('Browser response deadline exceeded; outcome uncertain; do not replay');
    this.name = 'ResponseTimeoutError';
  }
}

// Never propagate raw exception text, URLs, prompt or reply into evidence.
export function classifyBrowserFailure(error) {
  switch(error?.name) {
    case 'ResponseTimeoutError': case 'TimeoutError': return 'timeout';
    case 'LoginRequiredError': case 'SessionInvalidError': case 'ModelSelectionError': return 'request_rejected';
    case 'ScrapeError': return 'malformed_response';
    case 'ProtocolError': case 'TargetCloseError': case 'ConnectionClosedError': return 'transport';
    default: return 'unknown';
  }
}
