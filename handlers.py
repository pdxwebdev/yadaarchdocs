"""Architecture documentation plugin.

Serves the bundled static docs viewer at /archdocs/.
"""

import os

from tornado.web import RequestHandler, StaticFileHandler

SITE_DIR = os.path.join(os.path.dirname(__file__), "site")


class ArchDocsRootHandler(RequestHandler):
    def get(self):
        self.redirect("/archdocs/")


HANDLERS = [
    (r"/archdocs", ArchDocsRootHandler),
    (
        r"/archdocs/",
        StaticFileHandler,
        {"path": SITE_DIR, "default_filename": "index.html"},
    ),
    (r"/archdocs/(.*)", StaticFileHandler, {"path": SITE_DIR}),
]
