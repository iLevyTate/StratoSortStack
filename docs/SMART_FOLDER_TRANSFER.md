# Smart Folder configuration transfer (version 1)

Open Setup, then choose **Import / export**. Use **CSV template** to download a starter file, edit it in a spreadsheet, then choose the file or paste its contents. No files are moved or deleted by the importer.

## CSV

Required columns: `name,path`. Optional: `description,keywords`. Column order is flexible. Separate keywords with semicolons. Use UTF-8, with an optional BOM, and standard CSV quoting for commas, quotes and line breaks.

```csv
name,path,description,keywords
Invoices,Finance/Invoices,"Vendor bills and receipts","invoice;receipt"
Research,Research,"Research papers and notes",research
```

Choose a base directory in the dialog for relative paths. Absolute paths are also supported, subject to the normal Smart Folder destination checks on the current operating system. For another computer, update absolute paths to relative paths and choose a new base directory. Path traversal and device paths are rejected.

## JSON

The export is UTF-8 JSON and can be edited before importing. Example:

```json
{
  "format": "stratosort-smart-folders",
  "version": 1,
  "folders": [
    {
      "name": "Invoices",
      "path": "Finance/Invoices",
      "description": "Vendor bills and receipts",
      "keywords": ["invoice", "receipt"]
    }
  ],
  "namingDefaults": {
    "namingConvention": "subject-date",
    "dateFormat": "YYYY-MM-DD",
    "caseConvention": "kebab-case",
    "separator": "-"
  }
}
```

Only name, path, description and keywords are transferred. Export excludes the built-in Uncategorized destination, local identifiers, usage statistics, learned metadata, credentials, cloud provider overrides and file contents. Absolute paths and descriptions may contain sensitive information: review the exported JSON before sharing it.

The optional namingDefaults object contains the four application-wide file naming settings. Include it explicitly when exporting and opt in separately when importing. These are global defaults, not per-folder rules. Supported values:
- namingConvention: subject-date, date-subject, project-subject-date, category-subject, keep-original
- dateFormat: YYYY-MM-DD, MM-DD-YYYY, DD-MM-YYYY, YYYYMMDD
- caseConvention: kebab-case, snake_case, camelCase, PascalCase, lowercase, UPPERCASE
- separator: empty string, -, ., _

## Preview and application

The preview identifies invalid records and skips existing or conflicting names and destinations. Correct invalid records before applying. Confirm the preview to authorize creating missing directories. The import rechecks the list before application and uses the normal single-folder creation path for each row, including its security and permission checks. It does not update or remove existing destinations. Existing files may be indexed by the watcher under current settings; the importer never switches AI providers or grants cloud consent.

Imports are limited to 1 MiB and 1000 records. Each accepted destination is committed independently. A partial failure is reported per record; successful additions remain in place. Reopen or change the input and review a fresh preview before retrying. Naming defaults are not changed if any destination addition fails. No all-or-nothing rollback is attempted.

## Verification before release

Run the shared Jest suite and existing Smart Folder IPC and Setup tests. Exercise the actual file chooser and JSON/CSV download on macOS, Windows and Linux, relative path remapping, nested directories, protected or unwritable destinations, duplicate names, watcher indexing, cancellation before import, naming opt-in, and partial failure. Confirm that existing files are not moved and that no cloud overrides are created.
