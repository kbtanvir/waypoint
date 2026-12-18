"""Recorded routing-service replies, replayed: the live router's code on real replies, with no network.

Each recording file holds the exchanges of one trip, as the recorder in `recordings/` saved them.
A request is matched on its method, path and query or body, so the router must ask exactly what it
asked when recorded. A request with no recording fails as an unreachable service would."""

from __future__ import annotations

import json
from pathlib import Path

import httpx

from .ors import BASE_URL, OrsRouting


def exchange_key(method: str, path: str, params: dict | None, body: object) -> str:
    """One string per distinct request: its method, path, sorted query and canonical JSON body."""
    query = "&".join(f"{k}={v}" for k, v in sorted((params or {}).items()))
    return f"{method} {path}?{query} {json.dumps(body, sort_keys=True, separators=(',', ':'))}"


def request_key(req: httpx.Request) -> str:
    body = json.loads(req.content) if req.content else None
    return exchange_key(req.method, req.url.path, dict(req.url.params), body)


class ReplayTransport(httpx.BaseTransport):
    def __init__(self, folder: Path):
        self.replies: dict[str, dict] = {}
        for f in sorted(folder.glob("*.json")):
            for x in json.loads(f.read_text())["exchanges"]:
                self.replies[x["key"]] = x
        self.asked: list[str] = []

    def handle_request(self, request: httpx.Request) -> httpx.Response:
        key = request_key(request)
        self.asked.append(key)
        x = self.replies.get(key)
        if x is None:
            raise httpx.ConnectError(f"no recording for {request.method} {request.url.path}", request=request)
        if "json" in x:
            return httpx.Response(x["status"], json=x["json"], request=request)
        return httpx.Response(x["status"], text=x["text"], request=request)


def recorded_routing(folder: Path) -> OrsRouting:
    """The live router, answered from recordings. It has no key and never reaches the network."""
    r = OrsRouting("")
    r.name = "recorded"
    r._client = httpx.Client(base_url=BASE_URL, transport=ReplayTransport(folder))
    return r
