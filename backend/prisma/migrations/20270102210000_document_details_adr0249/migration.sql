-- ADR-0249: a passport's expiry date and number. The number is encrypted like the file.
ALTER TABLE "Document" ADD COLUMN "expiresOn" TEXT,
ADD COLUMN "numberEnc" TEXT;
