"""Patent application and claims data models."""

import datetime
from typing import Literal

from pydantic import BaseModel, Field


class ClaimStructure(BaseModel):
    """Structured representation of a patent claim with dependency analysis."""

    claim_number: int = Field(description="Sequential Claim Number as mentioned in the document")
    type: Literal["independent", "dependent"]
    category: Literal["apparatus", "method", "composition", "system"]
    depends_on: list[int] = Field(default_factory=list, description="Direct parent claim numbers")
    claim_text: str = Field(description="Original claim wording as filed")
    full_scope: str = Field(description="Expanded claim including all inherited limitations")
    limitations: list[str] = Field(description="All limitations (inherited + additional)")
    additional_limitations_over_parent: list[str] = Field(default_factory=list, description = "Additional limitation")
    dependency_chain: list[int] = Field(
        default_factory=list, description="All ancestor claims in flattened order"
    )
    independent_base_claim: int = Field(description="Root independent claim number")
    dependency_paths: list[list[int]] = Field(
        default_factory=list,
        description="All possible paths from independent to this claim (for multiple deps)",
    )


class ClaimTree(BaseModel):
    """Claim dependency tree structure."""

    claim_number: int = Field(description="Sequential Claim Number as mentioned in the document")
    direct_dependents: list[int] = Field(default_factory=list, description="Claim numbers of only direct dependent claims")
    all_dependents: list[int] = Field(default_factory=list, description="Claim Numbers of all dependent claims")


class ProsecutionHistory(BaseModel):
    """Prosecution history for a family member."""

    final_allowed_claims: list[int] = Field(default_factory=list)
    final_rejected_claims: list[int] = Field(default_factory=list)
    amendments_summary: str | None = None


class NonPatentApplication(BaseModel):
    type: Literal["non_patent"] = Field(description="Type of document")
    document_type: Literal["pdf", "docx", "txt"] | None = Field(default=None, description = "Type of document i.e. pdf, docx, txt")
    document_path: str = Field(description = "Full path of the document")
    document_language: str | None = Field(default=None, description="Language of document")


class InternationalSearchReport(BaseModel):
    """PCT International Search Report data."""

    date: datetime.date | None = Field(default=None, description="Date on which Search Report was made available")
    cited_documents: list["PatentApplication"] | None = Field(default=None, description="Cited Patent Documents in Search Report")
    opinion: Literal["positive", "negative", "mixed"] | None = None
    examiner_comments: str | None = Field(default=None, description="Examiner's written opinion")

class PCTApplication(NonPatentApplication):
    specification_document: NonPatentApplication = Field(default=None, description="Document containing the PCT specification")
    international_search_report : InternationalSearchReport = Field(default=None, description="InternationalSearchReport")


class FamilyDocuments(BaseModel):
    priority_documents : list["PatentApplication"] | None = Field(default=None, description="Documents from which a patent claims priority")
    pct_application: PCTApplication | None = Field(default=None, description = "PCT application of the patent document")
    foreign_counterparts: list["PatentApplication"] | None = Field(default=None, description = "Foreign Counterparts of the same patent application")


class PatentApplication(BaseModel):
    """Complete patent application data."""
    # Basic Info
    type: Literal["patent"] = Field(description="Type of document")
    application_number: str | None = Field(default = None, description="In case type is patent, application number with the Indian Patent Office")
    status: Literal["pending", "granted", "rejected", "abandoned", "expired", "withdrawn"] | None = Field(default=None, description="In case of patent, the status of the patent")
    patent_number: str | None = Field(default=None, description="In case of patent and status as granted, the allotted patent number")
    priority_date: datetime.date | None = Field(default=None, description="Date of first global filing. Application date of priority document")
    filing_date: datetime.date | None = Field(default = None, description = "Date of PCT application date")
    application_date: datetime.date | None = Field(default=None, description="Date of application of patent to Indian Patent Office")
    publication_date: datetime.date | None = Field(default = None, description = "Date of publishing of patent. Becomes date after which this becomes Prior Art for other patents")
    grant_date: datetime.date | None = Field(default = None, description = "Date of grant of patent")
    country: str | None = Field(default = None, description = "Country in which patent is filed")
    document_language: str | None = Field(default=None, description="Language of the patent")

    title: str = Field(description = "Title of the patent or document")
    applicant: str | None = Field(default=None, description = "Name of the application in case of patent")
    technology_domain: str | None = Field(default=None, decription = "Technology domain of the patent or the document")

    claims_document: NonPatentApplication = Field(description="Document containing patent claims")
    specification_document: NonPatentApplication = Field(description="Document containing patent's complete specification")
    family_documents: FamilyDocuments = Field(description="Family Documents for the patent")
    fer_document : NonPatentApplication = Field(description="Document containing FER by Indian Patent Office")


# Rebuild models to resolve forward references
InternationalSearchReport.model_rebuild()
FamilyDocuments.model_rebuild()