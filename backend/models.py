MODELS = {
    "claude": {
        "models": ["claude-opus-4-6", "claude-sonnet-4-6", "claude-haiku-4-5"],
        "default": "claude-opus-4-6",
        "efforts": ["low", "medium", "high", "max"],
        "default_effort": "max",
    },
    "codex": {
        "models": [
            "gpt-5.4",
            "gpt-5.3-codex",
            "gpt-5.3-codex-spark",
            "gpt-4.1",
            "o3",
            "o4-mini",
        ],
        "default": "gpt-5.4",
        "efforts": ["low", "medium", "high", "xhigh"],
        "default_effort": "xhigh",
    },
    "gemini": {
        "models": [
            "gemini-2.5-pro",
            "gemini-3.1-pro-preview",
            "gemini-3-pro-preview",
            "gemini-3-flash-preview",
            "gemini-2.5-flash",
            "gemini-2.5-flash-lite",
        ],
        "default": "gemini-2.5-pro",
    },
}
