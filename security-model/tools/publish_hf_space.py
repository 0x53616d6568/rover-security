"""Upload a prepared Space using locally authenticated Hugging Face credentials."""

import argparse
import hashlib
import json
from pathlib import Path

from huggingface_hub import HfApi, get_token
from huggingface_hub.errors import RepositoryNotFoundError


def publish(repo_id, bundle, public=False, sdk="gradio"):
    bundle = Path(bundle).resolve()
    manifest = json.loads((bundle / "bundle_manifest.json").read_text())
    paths = {p.relative_to(bundle).as_posix() for p in bundle.rglob("*") if p.is_file()}
    if paths != set(manifest) | {"bundle_manifest.json"}:
        raise ValueError("Unexpected or missing bundle files; prepare a new clean bundle")
    for name, expected in manifest.items():
        path = (bundle / name).resolve()
        if not path.is_relative_to(bundle) or hashlib.sha256(path.read_bytes()).hexdigest() != expected:
            raise ValueError(f"Bundle verification failed: {name}")
    if f"sdk: {sdk}\n" not in (bundle / "README.md").read_text(encoding="utf-8"):
        raise ValueError("Bundle README SDK does not match the requested Space SDK")
    if not get_token():
        raise ValueError("Hugging Face login required. Run .venv/Scripts/hf.exe auth login locally; do not paste tokens into chat.")
    api = HfApi()
    api.whoami()
    try:
        info = api.space_info(repo_id)
        if info.sdk != sdk:
            raise ValueError("Existing Space uses a different SDK; choose the matching SDK or a new Space name")
        if bool(info.private) != (not public):
            raise ValueError("Existing Space visibility differs from the requested visibility; specify the matching option")
    except RepositoryNotFoundError:
        api.create_repo(repo_id, repo_type="space", space_sdk=sdk, private=not public)
    result = api.upload_folder(repo_id=repo_id, repo_type="space", folder_path=bundle,
                               commit_message="Deploy RoverX frozen-model CSV analysis Space")
    print(f"Uploaded commit: {result.oid}")
    print(f"Space: https://huggingface.co/spaces/{repo_id}")
    print("Upload succeeded. Check the Space build/runtime before treating it as live.")
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", required=True, help="Your Hugging Face username/space-name")
    parser.add_argument("--bundle", type=Path, required=True)
    parser.add_argument("--public", action="store_true", help="Create a public Space; new Spaces default to private")
    parser.add_argument("--sdk", choices=("gradio", "static"), default="gradio")
    args = parser.parse_args()
    try:
        publish(args.repo, args.bundle, args.public, args.sdk)
    except (ValueError, OSError) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
