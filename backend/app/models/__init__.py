"""ORM models. Importing this package registers all tables on ``Base.metadata``.

Both Alembic (``target_metadata``) and the test suite (``Base.metadata.create_all``)
rely on importing this package so every table is known.
"""

from app.models.collection import DocumentCollection
from app.models.contact_message import ContactMessage
from app.models.diagram import Diagram
from app.models.generated_audio import GeneratedAudio
from app.models.job_checkpoint import DocumentChunkVector, JobCheckpoint
from app.models.otp_code import OtpCode
from app.models.processed_content import ProcessedContent
from app.models.refinement_turn import RefinementTurn
from app.models.uploaded_file import UploadedFile
from app.models.user import User

__all__ = [
    "User",
    "UploadedFile",
    "ProcessedContent",
    "GeneratedAudio",
    "OtpCode",
    "ContactMessage",
    "RefinementTurn",
    "DocumentCollection",
    "Diagram",
    "JobCheckpoint",
    "DocumentChunkVector",
]
