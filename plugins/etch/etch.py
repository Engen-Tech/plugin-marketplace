#!/usr/bin/env python3
import base64
import os
import threading
import uuid
from datetime import datetime, timedelta
from pathlib import Path
from typing import NamedTuple, Optional, Protocol, Sequence

import httpx
from google import genai
from google.genai import types
from mcp.server.mcpserver import MCPServer

DEFAULT_MODEL = "gemini-nano-banana-2.1"  # Nano Banana 2.1, default for final renders
FAST_MODEL = "gemini-3.1-flash-lite-image"  # Nano Banana 2 Lite, fast 1K option drafts
PRO_MODEL = "gemini-3-pro-image"  # Nano Banana Pro GA
ALLOWED_ASPECT_RATIOS = {"1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "4:5", "5:4", "21:9"}
EXTREME_ASPECT_RATIOS = {"4:1", "1:4", "8:1", "1:8"}  # Nano Banana 2.1 / Flash-Lite ratios
ALLOWED_RESOLUTIONS = {"1K", "2K", "4K"}  # Pro's tiers
NB2_1_RESOLUTIONS = ALLOWED_RESOLUTIONS | {"512px"}
FAST_RESOLUTIONS = {"1K"}  # Flash-Lite supports 1K only
THINKING_LEVELS = frozenset({"minimal", "medium", "high"})
MAX_JOBS = 10
MAX_VARIANTS = 5  # max agent-authored compositions per start_variant_job call
JOB_TTL = timedelta(minutes=10)
MAX_AUDIENCE_LEN = 4000
MAX_REFERENCE_IMAGE_BYTES = 20 * 1024 * 1024  # 20 MB per-file cap for reference images


class ReferenceImage(NamedTuple):
    """A provider-agnostic reference image: raw bytes plus its MIME type."""

    image_bytes: bytes
    mime_type: str


# --- Provider seam ---------------------------------------------------------
# One abstraction over image backends. Adapters take a prompt plus etch's
# semantic (aspect_ratio, resolution) and return PNG bytes. The key is injected
# per call (never read from env inside an adapter) so resolution stays fail-fast
# at the tool layer and the adapters stay testable.


class GenerationError(RuntimeError):
    """A sanitized, provider-agnostic generation failure.

    Adapters wrap provider-native exceptions (httpx errors, SDK errors) in this
    type so the message stored in job state never leaks URLs, keys, or raw HTML.
    Subclasses RuntimeError to stay compatible with the existing error contract.
    Messages tagged ``NO_IMAGE:`` mark the "model returned no image" case.
    """


class ImageProvider(Protocol):
    """The seam every image backend implements. ``generate`` returns PNG bytes."""

    model_id: str
    key_env_var: str
    max_reference_images: int
    supported_thinking_levels: frozenset[str]

    def supports(self, aspect_ratio: str, resolution: str) -> bool: ...
    def describe_support(self) -> str: ...
    def generate(
        self,
        prompt: str,
        aspect_ratio: str,
        resolution: str,
        api_key: str,
        reference_images: Sequence[ReferenceImage] = (),
        thinking_level: Optional[str] = None,
    ) -> bytes: ...


class GeminiProvider:
    """Google Gemini image models. Takes aspect_ratio and resolution natively.

    Parameterized by ``model_id``, supported resolutions/aspect ratios, and
    supported thinking levels so Pro and Nano Banana 2 / 2.1 / Lite share the
    same ``generate()`` SDK path and differ only in registration.
    """

    key_env_var = "GOOGLE_API_KEY"
    max_reference_images = 14

    # etch resolution token -> the image_size string the google-genai SDK
    # expects. SDK literal "512" corresponds to etch's "512px"; "1K", "2K", and
    # "4K" pass through unchanged.
    _IMAGE_SIZE_MAP: dict[str, str] = {"512px": "512", "1K": "1K", "2K": "2K", "4K": "4K"}

    def __init__(
        self,
        model_id: str = DEFAULT_MODEL,
        supported_resolutions: frozenset[str] = frozenset(ALLOWED_RESOLUTIONS),
        supported_aspect_ratios: frozenset[str] = frozenset(ALLOWED_ASPECT_RATIOS),
        supported_thinking_levels: frozenset[str] = frozenset({"high"}),
    ) -> None:
        self.model_id = model_id
        self._supported_resolutions = frozenset(supported_resolutions)
        self._supported_aspect_ratios = frozenset(supported_aspect_ratios)
        self.supported_thinking_levels = frozenset(supported_thinking_levels)

    def supports(self, aspect_ratio: str, resolution: str) -> bool:
        return (
            aspect_ratio in self._supported_aspect_ratios
            and resolution in self._supported_resolutions
        )

    def describe_support(self) -> str:
        return (
            f"aspect_ratio ∈ {sorted(self._supported_aspect_ratios)}, "
            f"resolution ∈ {sorted(self._supported_resolutions)}, "
            f"reference_images <= {self.max_reference_images}, "
            f"thinking_level ∈ {sorted(self.supported_thinking_levels)}"
        )

    def generate(
        self,
        prompt: str,
        aspect_ratio: str,
        resolution: str,
        api_key: str,
        reference_images: Sequence[ReferenceImage] = (),
        thinking_level: Optional[str] = None,
    ) -> bytes:
        parts = [
            types.Part.from_bytes(data=image_bytes, mime_type=mime_type)
            for image_bytes, mime_type in reference_images
        ]
        parts.append(types.Part(text=prompt))
        config_kwargs: dict = {
            "max_output_tokens": 32768,
            "response_modalities": ["IMAGE"],
            "image_config": types.ImageConfig(
                aspect_ratio=aspect_ratio,
                image_size=self._IMAGE_SIZE_MAP.get(resolution, resolution),
            ),
        }
        if thinking_level is not None:
            config_kwargs["thinking_config"] = types.ThinkingConfig(
                thinking_level=thinking_level.upper()
            )
        try:
            client = genai.Client(api_key=api_key)
            response = client.models.generate_content(
                model=self.model_id,
                contents=[types.Content(role="user", parts=parts)],
                config=types.GenerateContentConfig(**config_kwargs),
            )
        except Exception as e:
            raise GenerationError(f"Gemini request failed: {type(e).__name__}") from e

        if not response.candidates:
            feedback = getattr(response, "prompt_feedback", None)
            raise GenerationError(
                f"NO_IMAGE: Gemini returned no candidates (prompt_feedback={feedback})"
            )
        candidate = response.candidates[0]
        if not candidate.content or not candidate.content.parts:
            reason = getattr(candidate, "finish_reason", None)
            raise GenerationError(f"NO_IMAGE: Gemini returned empty content (finish_reason={reason})")
        for part in candidate.content.parts:
            inline = getattr(part, "inline_data", None)
            if inline and inline.data:
                data = inline.data
                return base64.b64decode(data) if isinstance(data, str) else data
        raise GenerationError("NO_IMAGE: Gemini response had no inline image data")


class MAIProvider:
    """Microsoft MAI-Image-2.7, reachable via two transports.

    Selected by the ``MAI_TRANSPORT`` env var (default ``"foundry"``):

    - ``foundry`` — Azure AI Foundry REST.
      - Text-to-image: POSTs JSON ``{model, prompt, width, height, output_format}``
        to ``{MAI_ENDPOINT}/mai/v1/images/generations`` with an ``api-key`` header.
      - With ``reference_images`` (1..5): POSTs multipart form-data to
        ``{MAI_ENDPOINT}/mai/v1/images/edits`` with ``image`` file parts.
      Reads ``data[0].b64_json``. Requires ``MAI_ENDPOINT`` and ``MAI_API_KEY``.
    - ``openrouter`` — OpenRouter's dedicated Image API (no Azure provisioning).
      POSTs ``{model, prompt, aspect_ratio, resolution, response_format, ...}``
      (with ``input_references`` data URLs when conditioned) to
      ``/api/v1/images`` with a ``Bearer`` token; reads ``data[0].b64_json``.
      Requires ``OPENROUTER_API_KEY``.

    Both transports share the same capability surface: 7 aspect ratios across
    ``1K`` and ``2K`` (up to ~4.19 MP; no ``21:9``, ``4K``, or ``thinking_level``)
    and up to 5 reference images.
    """

    model_id = "mai-image-2.7"
    max_reference_images = 5
    supported_thinking_levels: frozenset[str] = frozenset()

    # Supported (aspect_ratio, resolution) -> Foundry (width, height); dims are
    # multiples of 16, each >= 768, 1K w*h <= 1,048,576, 2K w*h <= 4,194,304.
    _SIZE_MAP: dict[tuple[str, str], tuple[int, int]] = {
        ("1:1", "1K"): (1024, 1024),
        ("16:9", "1K"): (1360, 768),
        ("9:16", "1K"): (768, 1360),
        ("4:3", "1K"): (1024, 768),
        ("3:4", "1K"): (768, 1024),
        ("3:2", "1K"): (1248, 832),
        ("2:3", "1K"): (832, 1248),
        ("1:1", "2K"): (2048, 2048),
        ("16:9", "2K"): (2720, 1536),
        ("9:16", "2K"): (1536, 2720),
        ("4:3", "2K"): (2304, 1728),
        ("3:4", "2K"): (1728, 2304),
        ("3:2", "2K"): (2496, 1664),
        ("2:3", "2K"): (1664, 2496),
    }

    _MIME_EXT_MAP: dict[str, str] = {
        "image/png": "png",
        "image/jpeg": "jpg",
        "image/webp": "webp",
        "image/heic": "heic",
    }

    _OPENROUTER_DEFAULT_URL = "https://openrouter.ai/api/v1/images"
    _OPENROUTER_DEFAULT_MODEL = "microsoft/mai-image-2.7"

    def __init__(
        self,
        transport: Optional[str] = None,
        endpoint: Optional[str] = None,
        deployment: Optional[str] = None,
        key_env_var: Optional[str] = None,
    ) -> None:
        # Read transport config once with os.environ.get (never raises at import).
        self._transport = (transport or os.environ.get("MAI_TRANSPORT", "foundry")).lower()
        if self._transport == "openrouter":
            self.key_env_var = key_env_var or "OPENROUTER_API_KEY"
            self._or_url = os.environ.get("OPENROUTER_URL", self._OPENROUTER_DEFAULT_URL)
            self._or_model = os.environ.get("MAI_OPENROUTER_MODEL", self._OPENROUTER_DEFAULT_MODEL)
        else:
            self.key_env_var = key_env_var or "MAI_API_KEY"
            self._endpoint = endpoint if endpoint is not None else os.environ.get("MAI_ENDPOINT")
            self._deployment = deployment or os.environ.get("MAI_DEPLOYMENT", "MAI-Image-2.7")

    def supports(self, aspect_ratio: str, resolution: str) -> bool:
        return (aspect_ratio, resolution) in self._SIZE_MAP

    def describe_support(self) -> str:
        return (
            f"{sorted(self._SIZE_MAP)} "
            f"(1K/2K across 7 ratios, up to {self.max_reference_images} reference images; "
            "no 21:9, 4K, or thinking_level)"
        )

    def generate(
        self,
        prompt: str,
        aspect_ratio: str,
        resolution: str,
        api_key: str,
        reference_images: Sequence[ReferenceImage] = (),
        thinking_level: Optional[str] = None,
    ) -> bytes:
        if len(reference_images) > self.max_reference_images:
            raise GenerationError(
                f"mai-image-2.7 supports at most {self.max_reference_images} reference images"
            )
        if thinking_level is not None:
            raise GenerationError("mai-image-2.7 does not support thinking_level")
        if self._transport == "openrouter":
            return self._generate_openrouter(
                prompt, aspect_ratio, resolution, api_key, reference_images
            )
        return self._generate_foundry(
            prompt, aspect_ratio, resolution, api_key, reference_images
        )

    def _lookup_size(self, aspect_ratio: str, resolution: str) -> tuple[int, int]:
        try:
            return self._SIZE_MAP[(aspect_ratio, resolution)]
        except KeyError as e:
            raise GenerationError(
                f"mai-image-2.7 does not support aspect_ratio={aspect_ratio!r}, "
                f"resolution={resolution!r}"
            ) from e

    @staticmethod
    def _decode_b64_data(body: dict, label: str) -> bytes:
        items = body.get("data") or []
        if not items or not items[0].get("b64_json"):
            raise GenerationError(f"NO_IMAGE: {label} response had no image data")
        return base64.b64decode(items[0]["b64_json"])

    def _generate_foundry(
        self,
        prompt: str,
        aspect_ratio: str,
        resolution: str,
        api_key: str,
        reference_images: Sequence[ReferenceImage] = (),
    ) -> bytes:
        width, height = self._lookup_size(aspect_ratio, resolution)
        if not self._endpoint:
            raise GenerationError("MAI_ENDPOINT is not configured")

        base = self._endpoint.rstrip("/")
        if reference_images:
            url = f"{base}/mai/v1/images/edits"
            data = {
                "model": self._deployment,
                "prompt": prompt,
                "width": str(width),
                "height": str(height),
            }
            files = [
                (
                    "image",
                    (
                        f"ref_{i}.{self._MIME_EXT_MAP.get(img.mime_type, 'png')}",
                        img.image_bytes,
                        img.mime_type,
                    ),
                )
                for i, img in enumerate(reference_images)
            ]
            body = self._request(url, {"api-key": api_key}, "MAI", data=data, files=files)
        else:
            url = f"{base}/mai/v1/images/generations"
            payload = {
                "model": self._deployment,
                "prompt": prompt,
                "width": width,
                "height": height,
                "output_format": "png",
            }
            body = self._post(url, {"api-key": api_key}, payload, "MAI")
        return self._decode_b64_data(body, "MAI")

    def _generate_openrouter(
        self,
        prompt: str,
        aspect_ratio: str,
        resolution: str,
        api_key: str,
        reference_images: Sequence[ReferenceImage] = (),
    ) -> bytes:
        self._lookup_size(aspect_ratio, resolution)
        payload: dict = {
            "model": self._or_model,
            "prompt": prompt,
            "aspect_ratio": aspect_ratio,
            "resolution": resolution,
            "response_format": "b64_json",
        }
        if reference_images:
            payload["input_references"] = [
                f"data:{img.mime_type};base64,{base64.b64encode(img.image_bytes).decode('ascii')}"
                for img in reference_images
            ]
        body = self._post(
            self._or_url, {"Authorization": f"Bearer {api_key}"}, payload, "OpenRouter"
        )
        return self._decode_b64_data(body, "OpenRouter")

    @classmethod
    def _post(cls, url: str, auth_headers: dict, payload: dict, label: str) -> dict:
        """POST JSON and return the parsed body, wrapping transport errors sanitized."""
        return cls._request(
            url,
            {**auth_headers, "Content-Type": "application/json"},
            label,
            json=payload,
        )

    @staticmethod
    def _request(url: str, headers: dict, label: str, **httpx_kwargs) -> dict:
        """POST to ``url`` and return the parsed JSON body with sanitized errors."""
        try:
            resp = httpx.post(url, headers=headers, timeout=120.0, **httpx_kwargs)
            resp.raise_for_status()
            return resp.json()
        except httpx.HTTPStatusError as e:
            raise GenerationError(f"{label} request failed (HTTP {e.response.status_code})") from e
        except httpx.HTTPError as e:
            raise GenerationError(f"{label} request error: {type(e).__name__}") from e
        except ValueError as e:  # JSON decode failure
            raise GenerationError(f"{label} returned a non-JSON response") from e


_NB2_ASPECT_RATIOS = frozenset(ALLOWED_ASPECT_RATIOS | EXTREME_ASPECT_RATIOS)

PROVIDERS: dict[str, ImageProvider] = {
    p.model_id: p
    for p in (
        GeminiProvider(
            model_id=DEFAULT_MODEL,
            supported_resolutions=frozenset(NB2_1_RESOLUTIONS),
            supported_aspect_ratios=_NB2_ASPECT_RATIOS,
            supported_thinking_levels=THINKING_LEVELS,
        ),
        GeminiProvider(
            model_id=FAST_MODEL,
            supported_resolutions=frozenset(FAST_RESOLUTIONS),
            supported_aspect_ratios=_NB2_ASPECT_RATIOS,
            supported_thinking_levels=frozenset(),
        ),
        GeminiProvider(
            model_id=PRO_MODEL,
            supported_resolutions=frozenset(ALLOWED_RESOLUTIONS),
            supported_aspect_ratios=frozenset(ALLOWED_ASPECT_RATIOS),
            supported_thinking_levels=frozenset({"high"}),
        ),
        MAIProvider(),
    )
}


def resolve_provider(model: str) -> ImageProvider:
    """Map a model id to its provider, or raise ValueError listing valid ids."""
    provider = PROVIDERS.get(model)
    if provider is None:
        raise ValueError(f"unknown model {model!r}; available: {sorted(PROVIDERS)}")
    return provider


def validate_capabilities(provider: ImageProvider, aspect_ratio: str, resolution: str) -> None:
    """Reject an (aspect_ratio, resolution) the provider can't honor, with a clear message."""
    if not provider.supports(aspect_ratio, resolution):
        raise ValueError(
            f"{provider.model_id} does not support aspect_ratio={aspect_ratio!r}, "
            f"resolution={resolution!r}. Supported: {provider.describe_support()}"
        )


def validate_thinking_level(
    provider: ImageProvider, thinking_level: Optional[str]
) -> Optional[str]:
    """Normalize and validate an optional thinking_level against the provider."""
    if thinking_level is None:
        return None
    normalized = thinking_level.strip().lower()
    if not normalized:
        return None
    supported = getattr(provider, "supported_thinking_levels", frozenset())
    if not supported:
        raise ValueError(f"{provider.model_id} does not support thinking_level")
    if normalized not in supported:
        raise ValueError(
            f"{provider.model_id} does not support thinking_level={thinking_level!r}. "
            f"Supported: {sorted(supported)}"
        )
    return normalized


def resolve_api_key(provider: ImageProvider) -> str:
    """Read the selected provider's key from the environment (fail-fast)."""
    api_key = os.environ.get(provider.key_env_var)
    if not api_key:
        raise RuntimeError(f"{provider.key_env_var} environment variable is not set")
    return api_key


# Magic-byte signatures for the reference-image formats we accept.
_MAGIC_BYTES: dict[bytes, str] = {
    b"\x89PNG\r\n\x1a\n": "image/png",
    b"\xff\xd8\xff": "image/jpeg",
}
_EXTENSION_MIME_TYPES: dict[str, str] = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".heic": "image/heic",
    ".heif": "image/heic",
}


def _detect_image_mime_type(data: bytes, suffix: str) -> Optional[str]:
    """Detect a reference image's MIME type from magic bytes, falling back to extension."""
    for magic, mime_type in _MAGIC_BYTES.items():
        if data.startswith(magic):
            return mime_type
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    if data[4:8] == b"ftyp":
        return "image/heic"
    return _EXTENSION_MIME_TYPES.get(suffix.lower())


def _load_reference_images(paths: list[str], provider: ImageProvider) -> list[ReferenceImage]:
    """Read and validate reference image files for a tool call, tool-boundary side.

    Raises ValueError with a clear message on: a missing/unreadable file, an
    unsupported format (only PNG/JPEG/WebP/HEIC), too many images for the
    provider, a provider that doesn't support reference conditioning at all
    (``max_reference_images == 0``), or a file over ``MAX_REFERENCE_IMAGE_BYTES``.
    """
    if not paths:
        return []
    if provider.max_reference_images == 0:
        raise ValueError(f"{provider.model_id} does not support reference-image conditioning")
    if len(paths) > provider.max_reference_images:
        raise ValueError(
            f"{provider.model_id} supports at most {provider.max_reference_images} "
            f"reference images (got {len(paths)})"
        )

    images: list[ReferenceImage] = []
    for raw_path in paths:
        path = Path(raw_path)
        try:
            data = path.read_bytes()
        except OSError as e:
            raise ValueError(f"cannot read reference image {raw_path!r}: {e}") from e

        if len(data) > MAX_REFERENCE_IMAGE_BYTES:
            raise ValueError(
                f"reference image {raw_path!r} is {len(data)} bytes, "
                f"exceeding the {MAX_REFERENCE_IMAGE_BYTES}-byte limit"
            )

        mime_type = _detect_image_mime_type(data, path.suffix)
        if mime_type is None:
            raise ValueError(
                f"reference image {raw_path!r} is not a supported format "
                "(expected PNG, JPEG, WebP, or HEIC)"
            )
        images.append(ReferenceImage(data, mime_type))

    return images


mcp = MCPServer("etch")

_jobs: dict[str, dict] = {}
_jobs_lock = threading.Lock()


def _build_prompt(description: str, audience: Optional[str]) -> str:
    """Construct the prompt sent to the image model.

    When audience is None, empty, or whitespace-only, returns the description
    unchanged (byte-identical to the pre-audience behavior).
    """
    if audience is None or not audience.strip():
        return description
    audience_text = audience.strip()
    if len(audience_text) > MAX_AUDIENCE_LEN:
        raise ValueError(
            f"audience must be {MAX_AUDIENCE_LEN} characters or fewer "
            f"(got {len(audience_text)})"
        )
    return (
        f"[Target audience]\n{audience_text}\n"
        "Tailor abstraction level, vocabulary, what to emphasize, "
        "what to omit, and visual register to suit this audience.\n\n"
        f"[Diagram]\n{description}"
    )


def _cleanup_jobs() -> None:
    now = datetime.now()
    with _jobs_lock:
        for jid in [j for j, job in _jobs.items() if now - job["created"] > JOB_TTL]:
            del _jobs[jid]
        if len(_jobs) > MAX_JOBS:
            done = sorted(
                (
                    (jid, job["created"])
                    for jid, job in _jobs.items()
                    if job["status"] in ("complete", "failed")
                ),
                key=lambda x: x[1],
            )
            for jid, _ in done[: len(_jobs) - MAX_JOBS]:
                del _jobs[jid]


def _run_generation(
    job_id: str,
    provider: ImageProvider,
    api_key: str,
    description: str,
    audience: Optional[str],
    aspect_ratio: str,
    resolution: str,
    output_dir: Path,
    reference_images: Sequence[ReferenceImage] = (),
    thinking_level: Optional[str] = None,
) -> None:
    try:
        with _jobs_lock:
            _jobs[job_id]["status"] = "generating"

        prompt = _build_prompt(description, audience)
        gen_kwargs: dict = {"reference_images": reference_images}
        if thinking_level is not None:
            gen_kwargs["thinking_level"] = thinking_level
        image_bytes = provider.generate(
            prompt, aspect_ratio, resolution, api_key, **gen_kwargs
        )

        output_dir.mkdir(parents=True, exist_ok=True)
        file_path = output_dir / f"diagram_{datetime.now():%Y%m%d_%H%M%S}_{job_id[:8]}.png"
        file_path.write_bytes(image_bytes)

        with _jobs_lock:
            _jobs[job_id]["status"] = "complete"
            _jobs[job_id]["file_path"] = str(file_path)
    except Exception as e:
        with _jobs_lock:
            _jobs[job_id]["status"] = "failed"
            _jobs[job_id]["error"] = f"{type(e).__name__}: {e}"


def _generate_variant(
    job_id: str,
    index: int,
    provider: ImageProvider,
    api_key: str,
    description: str,
    audience: Optional[str],
    aspect_ratio: str,
    resolution: str,
    output_dir: Path,
    thinking_level: Optional[str] = None,
) -> None:
    """Generate one variant (input position ``index``) and record its outcome.

    Success and failure are both recorded per-slot under ``_jobs_lock``; the
    coordinating ``_run_variant_job`` decides the overall job status once every
    variant thread has finished.
    """
    try:
        prompt = _build_prompt(description, audience)
        gen_kwargs: dict = {}
        if thinking_level is not None:
            gen_kwargs["thinking_level"] = thinking_level
        image_bytes = provider.generate(
            prompt, aspect_ratio, resolution, api_key, **gen_kwargs
        )

        output_dir.mkdir(parents=True, exist_ok=True)
        file_path = (
            output_dir
            / f"variant_{index + 1}_{datetime.now():%Y%m%d_%H%M%S}_{job_id[:8]}.png"
        )
        file_path.write_bytes(image_bytes)

        with _jobs_lock:
            job = _jobs.get(job_id)
            if job is not None:
                job["variant_statuses"][index] = "complete"
                job["variant_paths"][index] = str(file_path)
    except Exception as e:
        with _jobs_lock:
            job = _jobs.get(job_id)
            if job is not None:
                job["variant_statuses"][index] = "failed"
                job["variant_errors"][index] = f"{type(e).__name__}: {e}"


def _run_variant_job(
    job_id: str,
    provider: ImageProvider,
    api_key: str,
    descriptions: list[str],
    audience: Optional[str],
    aspect_ratio: str,
    resolution: str,
    output_dir: Path,
    thinking_level: Optional[str] = None,
) -> None:
    """Fan a variant job out to one generation thread per description, then finalize.

    Plays _run_generation's role for multi-image jobs: runs on the job's
    background thread, flips the job to "generating", generates every variant
    concurrently (one daemon thread each), waits for all of them, and marks the
    job "complete" when at least one variant saved (check_job_status reports
    k/n) or "failed" with aggregated error info when none did.
    """
    with _jobs_lock:
        job = _jobs.get(job_id)
        if job is None:
            return
        job["status"] = "generating"
        job["variant_statuses"] = ["generating"] * len(descriptions)

    threads = [
        threading.Thread(
            target=_generate_variant,
            args=(
                job_id,
                i,
                provider,
                api_key,
                description,
                audience,
                aspect_ratio,
                resolution,
                output_dir,
                thinking_level,
            ),
            daemon=True,
        )
        for i, description in enumerate(descriptions)
    ]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    with _jobs_lock:
        job = _jobs.get(job_id)
        if job is None:
            return
        if any(path is not None for path in job["variant_paths"]):
            job["status"] = "complete"
        else:
            job["status"] = "failed"
            errors = [e for e in job["variant_errors"] if e is not None]
            job["error"] = "; ".join(errors) if errors else "unknown error"


@mcp.tool()
def start_diagram_job(
    description: str,
    aspect_ratio: str = "16:9",
    resolution: str = "2K",
    output_dir: Optional[str] = None,
    audience: Optional[str] = None,
    model: str = DEFAULT_MODEL,
    reference_images: Optional[list[str]] = None,
    thinking_level: Optional[str] = None,
) -> str:
    """Start an async diagram-generation job. Returns a job_id; poll check_job_status.

    Args:
        description: What to draw — components, labels, relationships.
        aspect_ratio: 1:1, 16:9, 9:16, 4:3, 3:4, 3:2, 2:3, 4:5, 5:4, or 21:9
            ("gemini-nano-banana-2.1" and "gemini-3.1-flash-lite-image" also
            accept 4:1, 1:4, 8:1, and 1:8; "mai-image-2.7" supports 1:1, 16:9,
            9:16, 4:3, 3:4, 3:2, and 2:3).
        resolution: 1K, 2K, or 4K ("gemini-nano-banana-2.1" also accepts
            512px; "gemini-3.1-flash-lite-image" is 1K only; "mai-image-2.7"
            supports 1K and 2K).
        output_dir: Where to save the PNG (defaults to cwd).
        audience: Optional free-form description of the target audience.
            When provided, the description is wrapped with a frame instructing
            the model to tailor abstraction, vocabulary, emphasis, and visual
            register accordingly. Skill callers (see skills/etch/SKILL.md) are
            expected to author rich audience prose; raw human-typed audience
            strings ("for developers") also work but produce weaker steering.
        model: Image backend. "gemini-nano-banana-2.1" (default) supports all
            14 ratios at 512px/1K/2K/4K, up to 14 reference images, and
            configurable thinking_level. "gemini-3.1-flash-lite-image" is the
            fast 1K draft backend (all 14 ratios, 14 reference images).
            "gemini-3-pro-image" supports 10 standard ratios at 1K/2K/4K and
            14 reference images ("high" thinking). "mai-image-2.7" supports
            7 ratios at 1K/2K and up to 5 reference images (no 21:9 or 4K).
        reference_images: Optional list of image file paths on disk (PNG,
            JPEG, WebP, or HEIC) to condition generation on — typically a
            prior job's output PNG or a winning variant, used to refine a
            draft into a final diagram over successive calls. Gemini accepts
            up to 14 reference images; "mai-image-2.7" accepts up to 5.
        thinking_level: Optional reasoning depth ("minimal", "medium", or
            "high") on "gemini-nano-banana-2.1" ("gemini-3-pro-image" accepts
            only "high"; "gemini-3.1-flash-lite-image" and "mai-image-2.7"
            reject it). Omit to use the model's default.
    """
    provider = resolve_provider(model)
    validate_capabilities(provider, aspect_ratio, resolution)
    normalized_thinking = validate_thinking_level(provider, thinking_level)
    api_key = resolve_api_key(provider)

    # Validate audience eagerly: raises ValueError if over cap, before queuing.
    _build_prompt(description, audience)

    # Load + validate reference images eagerly (fail-fast, before queuing).
    loaded_references = _load_reference_images(reference_images or [], provider)

    _cleanup_jobs()
    job_id = str(uuid.uuid4())
    out_dir = Path(output_dir) if output_dir else Path.cwd()

    with _jobs_lock:
        _jobs[job_id] = {"status": "queued", "created": datetime.now()}

    run_args = (
        job_id,
        provider,
        api_key,
        description,
        audience,
        aspect_ratio,
        resolution,
        out_dir,
        loaded_references,
    )
    run_kwargs = {"thinking_level": normalized_thinking} if normalized_thinking is not None else {}

    threading.Thread(
        target=_run_generation,
        args=run_args,
        kwargs=run_kwargs,
        daemon=True,
    ).start()

    return job_id


@mcp.tool()
def start_variant_job(
    descriptions: list[str],
    aspect_ratio: str = "16:9",
    resolution: str = "1K",
    output_dir: Optional[str] = None,
    audience: Optional[str] = None,
    model: str = FAST_MODEL,
    thinking_level: Optional[str] = None,
) -> str:
    """Start an async job generating one image per composition description.

    Author up to 5 DISTINCT compositions of the SAME diagram — varying layout,
    grouping, and emphasis — and pass them as ``descriptions``; one image is
    generated per entry, concurrently, under a single job_id. Repeating the
    same string is allowed: the models are seedless, so each repeat is an
    independent roll. Defaults to Nano Banana 2 Lite
    (``gemini-3.1-flash-lite-image``) at 1K for fast option generation; once
    you pick a winner, render the high-detail final with
    ``start_diagram_job(model="gemini-nano-banana-2.1", resolution="2K",
    thinking_level="high", reference_images=[pick])``.

    Args:
        descriptions: 1..5 prompts, one distinct composition each. Results are
            tracked in input order, so each saved path maps back to the
            composition that produced it.
        aspect_ratio: Aspect ratio shared by all variants (all 14 ratios on
            "gemini-3.1-flash-lite-image" and "gemini-nano-banana-2.1"; 10 on
            Pro; 7 on "mai-image-2.7").
        resolution: 1K (default on "gemini-3.1-flash-lite-image", which is 1K
            only); other models keep their own tiers ("gemini-nano-banana-2.1"
            supports 512px/1K/2K/4K, "gemini-3-pro-image" supports 1K/2K/4K,
            "mai-image-2.7" supports 1K/2K).
        output_dir: Where to save the PNGs (defaults to cwd). Each variant
            gets its own file; filenames carry the 1-based variant index.
        audience: Optional free-form description of the target audience; each
            description is individually wrapped with the same audience frame
            (see start_diagram_job).
        model: Image backend used for every variant in the job (default
            "gemini-3.1-flash-lite-image", Nano Banana 2 Lite).
        thinking_level: Optional reasoning depth ("minimal", "medium", or
            "high") on "gemini-nano-banana-2.1" ("gemini-3.1-flash-lite-image"
            and "mai-image-2.7" reject it). Omit to use model default.

    Returns a job_id; poll check_job_status for k/n progress and, on
    completion, the saved paths in input order.
    """
    provider = resolve_provider(model)
    validate_capabilities(provider, aspect_ratio, resolution)
    normalized_thinking = validate_thinking_level(provider, thinking_level)
    if not 1 <= len(descriptions) <= MAX_VARIANTS:
        raise ValueError(
            f"descriptions must contain between 1 and {MAX_VARIANTS} "
            f"compositions (got {len(descriptions)})"
        )
    api_key = resolve_api_key(provider)

    # Validate audience eagerly against each description's wrap: raises
    # ValueError if over cap, before any job is queued.
    for description in descriptions:
        _build_prompt(description, audience)

    _cleanup_jobs()
    job_id = str(uuid.uuid4())
    out_dir = Path(output_dir) if output_dir else Path.cwd()
    total = len(descriptions)

    with _jobs_lock:
        _jobs[job_id] = {
            "status": "queued",
            "created": datetime.now(),
            "kind": "variant",
            "total": total,
            "variant_statuses": ["queued"] * total,
            "variant_paths": [None] * total,
            "variant_errors": [None] * total,
        }

    variant_args = (
        job_id,
        provider,
        api_key,
        list(descriptions),
        audience,
        aspect_ratio,
        resolution,
        out_dir,
    )
    variant_kwargs = (
        {"thinking_level": normalized_thinking} if normalized_thinking is not None else {}
    )

    threading.Thread(
        target=_run_variant_job,
        args=variant_args,
        kwargs=variant_kwargs,
        daemon=True,
    ).start()

    return job_id


def _variant_status(snapshot: dict, elapsed: float) -> str:
    """Render a variant job's status line (single-image lines live in check_job_status)."""
    total = snapshot["total"]
    succeeded = sum(1 for s in snapshot["variant_statuses"] if s == "complete")
    status = snapshot["status"]
    if status == "complete":
        lines = [
            f"variant {i + 1}: {path}"
            for i, path in enumerate(snapshot["variant_paths"])
            if path is not None
        ]
        return (
            f"complete ({elapsed:.0f}s) — {succeeded}/{total} variants saved\n"
            + "\n".join(lines)
        )
    if status == "failed":
        return f"failed ({elapsed:.0f}s): {snapshot.get('error', 'unknown error')}"
    if status == "generating":
        return f"generating ({elapsed:.0f}s elapsed, {succeeded}/{total} complete)"
    return f"queued ({elapsed:.0f}s elapsed)"


@mcp.tool()
def check_job_status(job_id: str) -> str:
    """Check progress of a diagram job. Poll every ~10s; generation typically takes 30-60s.

    Single-image jobs (start_diagram_job) return one of:
      - "queued (Xs elapsed)"
      - "generating (Xs elapsed, typically 30-60s)"
      - "complete (Xs) — saved to <path>"
      - "failed (Xs): <reason>"

    Variant jobs (start_variant_job) return one of:
      - "queued (Xs elapsed)"
      - "generating (Xs elapsed, k/n complete)"
      - "complete (Xs) — k/n variants saved", followed by one
        "variant <i>: <path>" line per saved image, in input order
      - "failed (Xs): <reason>" (no variant succeeded)
    """
    _cleanup_jobs()
    with _jobs_lock:
        job = _jobs.get(job_id)
        if job is None:
            raise ValueError(f"job not found: {job_id}")
        snapshot = dict(job)

    elapsed = (datetime.now() - snapshot["created"]).total_seconds()
    if snapshot.get("kind") == "variant":
        return _variant_status(snapshot, elapsed)
    status = snapshot["status"]
    if status == "complete":
        return f"complete ({elapsed:.0f}s) — saved to {snapshot['file_path']}"
    if status == "failed":
        return f"failed ({elapsed:.0f}s): {snapshot.get('error', 'unknown error')}"
    if status == "generating":
        return f"generating ({elapsed:.0f}s elapsed, typically 30-60s)"
    return f"queued ({elapsed:.0f}s elapsed)"


def main():
    mcp.run()


if __name__ == "__main__":
    main()
