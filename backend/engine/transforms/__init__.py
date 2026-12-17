"""Every lookup Vantage can run. Importing this package registers them all in engine.registry.REGISTRY.

Import order is registration order, which is the order sources appear in a
run's plan and in /sources, so keep related sources together.
"""
# isort: skip_file
# ruff: noqa: F401
from __future__ import annotations

from . import footprint, github  # usernames
from . import email, mail  # email addresses
from . import domain, rdap  # domains (rdap also covers IPs)
from . import ip
from . import phone, crypto, local
