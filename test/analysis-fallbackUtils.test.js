/**
 * Tests for Analysis Fallback Utils
 * Tests intelligent categorization, keyword extraction, and name sanitization
 */

describe('Analysis Fallback Utils', () => {
  let getIntelligentCategory;
  let getIntelligentKeywords;
  let safeSuggestedName;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.resetModules();

    const module = require('../src/main/analysis/fallbackUtils');
    getIntelligentCategory = module.getIntelligentCategory;
    getIntelligentKeywords = module.getIntelligentKeywords;
    safeSuggestedName = module.safeSuggestedName;
  });

  describe('getIntelligentCategory', () => {
    describe('pattern-based categorization', () => {
      test('detects financial documents', () => {
        expect(getIntelligentCategory('invoice_2024.pdf', '.pdf')).toBe('financial');
        expect(getIntelligentCategory('tax_return.pdf', '.pdf')).toBe('financial');
        expect(getIntelligentCategory('payment_receipt.pdf', '.pdf')).toBe('financial');
        expect(getIntelligentCategory('budget_report.xlsx', '.xlsx')).toBe('financial');
      });

      test('detects legal documents', () => {
        expect(getIntelligentCategory('contract_agreement.pdf', '.pdf')).toBe('legal');
        expect(getIntelligentCategory('terms_of_service.pdf', '.pdf')).toBe('legal');
        expect(getIntelligentCategory('license_agreement.docx', '.docx')).toBe('legal');
      });

      test('detects project documents', () => {
        expect(getIntelligentCategory('project_plan.pdf', '.pdf')).toBe('project');
        expect(getIntelligentCategory('requirements_spec.docx', '.docx')).toBe('project');
        expect(getIntelligentCategory('proposal_draft.pdf', '.pdf')).toBe('project');
      });

      test('detects personal documents', () => {
        expect(getIntelligentCategory('resume_2024.pdf', '.pdf')).toBe('personal');
        expect(getIntelligentCategory('my_cv.docx', '.docx')).toBe('personal');
        expect(getIntelligentCategory('personal_notes.txt', '.txt')).toBe('personal');
      });

      test('detects technical documents', () => {
        expect(getIntelligentCategory('user_manual.pdf', '.pdf')).toBe('technical');
        expect(getIntelligentCategory('installation_guide.docx', '.docx')).toBe('technical');
        expect(getIntelligentCategory('api_documentation.md', '.md')).toBe('technical');
      });

      test('detects research documents', () => {
        expect(getIntelligentCategory('research_study.pdf', '.pdf')).toBe('research');
        expect(getIntelligentCategory('data_analysis.docx', '.docx')).toBe('research');
        expect(getIntelligentCategory('survey_findings.pdf', '.pdf')).toBe('research');
      });

      test('detects marketing documents', () => {
        expect(getIntelligentCategory('marketing_campaign.pptx', '.pptx')).toBe('marketing');
        expect(getIntelligentCategory('brand_strategy.pdf', '.pdf')).toBe('marketing');
        expect(getIntelligentCategory('advertisement_content.pdf', '.pdf')).toBe('marketing');
      });

      test('detects HR documents', () => {
        expect(getIntelligentCategory('employee_handbook.pdf', '.pdf')).toBe('hr');
        expect(getIntelligentCategory('hiring_policy.docx', '.docx')).toBe('hr');
        expect(getIntelligentCategory('performance_review.pdf', '.pdf')).toBe('hr');
      });
    });

    describe('extension-based fallback', () => {
      // Note: Function returns capitalized folder names to match typical smart folder names
      test('returns Documents for pdf files', () => {
        expect(getIntelligentCategory('random_file.pdf', '.pdf')).toBe('Documents');
      });

      test('returns Images for image files', () => {
        expect(getIntelligentCategory('photo.jpg', '.jpg')).toBe('Images');
        expect(getIntelligentCategory('icon.png', '.png')).toBe('Images');
      });

      test('returns Videos for video files', () => {
        expect(getIntelligentCategory('movie.mp4', '.mp4')).toBe('Videos');
      });

      test('returns Spreadsheets for spreadsheet files', () => {
        // Use filename that doesn't match any pattern keywords
        expect(getIntelligentCategory('numbers.xlsx', '.xlsx')).toBe('Spreadsheets');
      });

      test('maps data files to real default-taxonomy folders (no phantom "Data" bucket)', () => {
        // Regression: csv/json/xml previously mapped to a non-existent "Data"
        // folder, so every such file deterministically fell to Uncategorized.
        // CSV is tabular → Spreadsheets; json/xml are structured text → Documents.
        expect(getIntelligentCategory('records.csv', '.csv')).toBe('Spreadsheets');
        expect(getIntelligentCategory('settings.json', '.json')).toBe('Documents');
        expect(getIntelligentCategory('feed.xml', '.xml')).toBe('Documents');
      });

      test('returns Archives for archive files', () => {
        expect(getIntelligentCategory('files.zip', '.zip')).toBe('Archives');
        expect(getIntelligentCategory('files.tgz', '.tgz')).toBe('Archives');
        expect(getIntelligentCategory('files.bz2', '.bz2')).toBe('Archives');
      });

      test('returns Documents for unknown extensions', () => {
        expect(getIntelligentCategory('random.xyz', '.xyz')).toBe('Documents');
      });

      test('returns 3D Prints for mesh / slicer files', () => {
        expect(getIntelligentCategory('benchy.stl', '.stl')).toBe('3D Prints');
        const folders = [
          { name: 'Documents', path: '/Documents' },
          { name: '3D Prints', path: '/3D Prints', description: 'STL and G-code' }
        ];
        expect(getIntelligentCategory('job.gcode', '.gcode', folders)).toBe('3D Prints');
      });
    });

    describe('smart folder matching', () => {
      test('matches folder by name', () => {
        const smartFolders = [
          { name: 'Photos', path: '/Photos' },
          { name: 'Documents', path: '/Documents' }
        ];

        expect(getIntelligentCategory('vacation_photos.jpg', '.jpg', smartFolders)).toBe('Photos');
      });

      test('matches folder by description', () => {
        const smartFolders = [{ name: 'Work', description: 'Reports and analysis files' }];

        expect(getIntelligentCategory('quarterly_analysis.pdf', '.pdf', smartFolders)).toBe('Work');
      });

      test('matches folder by keywords', () => {
        // Need score >= 5 to match. Keywords give +4 each, so need 2 matches or use folder name
        const smartFolders = [{ name: 'Finance', keywords: ['invoice', 'receipt', 'payment'] }];

        // 'finance_invoice' gives: folder name match (+10) + keyword 'invoice' (+4) = 14
        expect(getIntelligentCategory('finance_invoice.pdf', '.pdf', smartFolders)).toBe('Finance');
      });

      test('matches folder by semantic tags', () => {
        const smartFolders = [
          { name: 'Projects', semanticTags: ['development', 'code', 'software'] }
        ];

        expect(getIntelligentCategory('software_design.pdf', '.pdf', smartFolders)).toBe(
          'Projects'
        );
      });

      test('falls back to pattern when score too low', () => {
        const smartFolders = [{ name: 'Other', path: '/Other' }];

        expect(getIntelligentCategory('invoice_2024.pdf', '.pdf', smartFolders)).toBe('financial');
      });

      test('handles empty smart folders array', () => {
        expect(getIntelligentCategory('invoice.pdf', '.pdf', [])).toBe('financial');
      });

      test('handles invalid smart folders', () => {
        const smartFolders = [null, { name: '' }, { name: null }, { name: 'Valid' }];

        // Should not crash
        expect(() => getIntelligentCategory('file.pdf', '.pdf', smartFolders)).not.toThrow();
      });

      test('keyword-pattern label that maps to no folder defers to extension→folder', () => {
        // Regression: a resume (pattern "personal") with the default taxonomy has
        // no "Personal" folder, so the pattern label would resolve to
        // Uncategorized. The extension (.pdf → Documents) reconciles to a real
        // folder and must win instead of dumping the file in Uncategorized.
        const defaultFolders = [
          { name: 'Documents' },
          { name: 'Images' },
          { name: 'Spreadsheets' },
          { name: 'Uncategorized' }
        ];
        expect(getIntelligentCategory('resume_2024.pdf', '.pdf', defaultFolders)).toBe('Documents');
        // CSV (pattern: none) reconciles directly to the real Spreadsheets folder.
        expect(getIntelligentCategory('export_data.csv', '.csv', defaultFolders)).toBe(
          'Spreadsheets'
        );
      });

      test('keyword-pattern label that maps to a real folder is honored', () => {
        // "financial" pattern with a real "Financial" folder must resolve there.
        const folders = [{ name: 'Financial' }, { name: 'Documents' }, { name: 'Uncategorized' }];
        expect(getIntelligentCategory('invoice_2024.pdf', '.pdf', folders)).toBe('Financial');
      });

      describe('an extension listed in a folder description', () => {
        test('letters inside a longer word are not the extension', () => {
          // "ai" is in "email", "details" and "training"; "mov" is in "removed".
          expect(
            getIntelligentCategory('logo.ai', '.ai', [
              { name: 'Correspondence', description: 'Email details and training' }
            ])
          ).not.toBe('Correspondence');
          expect(
            getIntelligentCategory('clip.mov', '.mov', [
              { name: 'Cleanup', description: 'Removed items' }
            ])
          ).not.toBe('Cleanup');
          expect(
            getIntelligentCategory('run.sh', '.sh', [
              { name: 'Money', description: 'Shipping and cash' }
            ])
          ).not.toBe('Money');
        });

        test('the extension as its own word still matches, with or without the dot', () => {
          expect(
            getIntelligentCategory('part.xyz', '.xyz', [
              { name: 'Lab', description: 'Instrument output: .xyz, .abc' }
            ])
          ).toBe('Lab');
          expect(
            getIntelligentCategory('part.xyz', '.xyz', [
              { name: 'Lab', description: 'xyz files from the instrument' }
            ])
          ).toBe('Lab');
          expect(
            getIntelligentCategory('part.xyz', '.xyz', [
              { name: 'Lab', description: 'Everything saved as XYZ.' }
            ])
          ).toBe('Lab');
          expect(
            getIntelligentCategory('main.c++', '.c++', [
              { name: 'Code', description: 'Sources (.c++/.h++)' }
            ])
          ).toBe('Code');
        });
      });
    });
  });

  describe('getIntelligentKeywords', () => {
    test('returns category-based keywords', () => {
      const keywords = getIntelligentKeywords('invoice.pdf', '.pdf');

      expect(keywords).toContain('financial');
    });

    test('adds keywords from filename', () => {
      const keywords = getIntelligentKeywords('quarterly_report_summary.pdf', '.pdf');

      expect(keywords).toContain('report');
      expect(keywords).toContain('summary');
    });

    test('adds extension as keyword', () => {
      const keywords = getIntelligentKeywords('file.pdf', '.pdf');

      expect(keywords).toContain('pdf');
    });

    test('limits keywords to 10 (increased to include semantic keywords)', () => {
      const keywords = getIntelligentKeywords(
        'report_summary_analysis_proposal_presentation.pdf',
        '.pdf'
      );

      // Limit increased from 7 to 10 to accommodate semantic extension keywords
      expect(keywords.length).toBeLessThanOrEqual(10);
    });

    test('handles unknown category', () => {
      const keywords = getIntelligentKeywords('random.xyz', '.xyz');

      expect(keywords).toContain('document');
    });
  });

  describe('safeSuggestedName', () => {
    test('preserves valid filename', () => {
      const result = safeSuggestedName('valid_file.pdf', '.pdf');

      expect(result).toBe('valid_file.pdf');
    });

    test('sanitizes invalid characters', () => {
      const result = safeSuggestedName('file<with>invalid:chars.pdf', '.pdf');

      expect(result).not.toContain('<');
      expect(result).not.toContain('>');
      expect(result).not.toContain(':');
      expect(result).toContain('.pdf');
    });

    test('replaces spaces with underscores', () => {
      const result = safeSuggestedName('file with spaces.pdf', '.pdf');

      expect(result).not.toContain(' ');
      expect(result).toContain('_');
    });

    test('handles reserved Windows names', () => {
      const result = safeSuggestedName('CON.pdf', '.pdf');

      expect(result).not.toBe('CON.pdf');
      expect(result).toContain('_file');
    });

    test('handles other reserved names', () => {
      expect(safeSuggestedName('PRN.txt', '.txt')).toContain('_file');
      expect(safeSuggestedName('AUX.doc', '.doc')).toContain('_file');
      expect(safeSuggestedName('NUL.pdf', '.pdf')).toContain('_file');
      expect(safeSuggestedName('COM1.txt', '.txt')).toContain('_file');
      expect(safeSuggestedName('LPT1.doc', '.doc')).toContain('_file');
    });

    test('handles empty filename', () => {
      const result = safeSuggestedName('.pdf', '.pdf');

      expect(result).toContain('unnamed_file');
    });

    test('handles leading dots', () => {
      const result = safeSuggestedName('...hidden.pdf', '.pdf');

      expect(result).not.toMatch(/^\./);
    });

    test('handles trailing dots', () => {
      const result = safeSuggestedName('file....pdf', '.pdf');

      expect(result).toContain('.pdf');
    });

    test('collapses multiple underscores', () => {
      const result = safeSuggestedName('file___with___many.pdf', '.pdf');

      expect(result).not.toContain('___');
    });

    test('truncates long filenames', () => {
      const longName = 'a'.repeat(300) + '.pdf';
      const result = safeSuggestedName(longName, '.pdf');

      expect(result.length).toBeLessThanOrEqual(204); // 200 + extension
    });

    test('preserves extension', () => {
      const result = safeSuggestedName('file.pdf', '.pdf');

      expect(result.endsWith('.pdf')).toBe(true);
    });

    test('handles special characters', () => {
      const result = safeSuggestedName('file|with?stars*.pdf', '.pdf');

      expect(result).not.toContain('|');
      expect(result).not.toContain('?');
      expect(result).not.toContain('*');
    });

    test('handles control characters', () => {
      const result = safeSuggestedName('file\u0000\u0001.pdf', '.pdf');

      expect(result).not.toContain('\u0000');
      expect(result).not.toContain('\u0001');
    });

    test('handles quotes and slashes', () => {
      const result = safeSuggestedName('file"with/slashes\\.pdf', '.pdf');

      expect(result).not.toContain('"');
      expect(result).not.toContain('/');
      expect(result).not.toContain('\\');
    });

    test('keeps a compound archive extension when given only its last part', () => {
      // path.extname('server_logs.tar.gz') is '.gz'
      expect(safeSuggestedName('server_logs.tar.gz', '.gz')).toBe('server_logs.tar.gz');
      expect(safeSuggestedName('Backup.TAR.XZ', '.xz')).toBe('Backup.TAR.XZ');
      expect(safeSuggestedName('notes.gz', '.gz')).toBe('notes.gz');
    });
  });
});

// Folder words are matched against the name's whole words. Substring
// matching filed "network" under a "Work" folder and "barcode" under "code".
describe('getIntelligentCategory — whole-word folder matching', () => {
  const { getIntelligentCategory } = require('../src/main/analysis/fallbackUtils');
  const work = { name: 'Work', description: 'Project management, resumes and task lists.' };
  const dev = { name: 'Development', description: 'Source code and scripts.' };

  test('a folder word inside a longer word is not a match', () => {
    expect(getIntelligentCategory('network-diagram.vsdx', '.vsdx', [work])).not.toBe('Work');
    expect(getIntelligentCategory('barcode-labels.pdf', '.pdf', [dev])).not.toBe('Development');
  });

  test('the folder word on its own still matches', () => {
    expect(getIntelligentCategory('work-plan-2026.docx', '.docx', [work])).toBe('Work');
  });

  test('a plural in the file name still matches a singular folder word', () => {
    const invoices = { name: 'Invoice', description: '' };
    expect(getIntelligentCategory('invoices-march.pdf', '.pdf', [invoices])).toBe('Invoice');
  });

  test('a multi-word folder name matches as a phrase', () => {
    const games = { name: 'Board games', description: '' };
    expect(getIntelligentCategory('my_board_games_list.txt', '.txt', [games])).toBe('Board games');
  });
});

describe('createFallbackAnalysis — a filename guess is not reported as confident', () => {
  const {
    createFallbackAnalysis,
    FILENAME_ONLY_CONFIDENCE
  } = require('../src/main/analysis/fallbackUtils');

  test('the confidence is capped at FILENAME_ONLY_CONFIDENCE whatever the caller asks', () => {
    const result = createFallbackAnalysis({
      fileName: 'report.pdf',
      fileExtension: '.pdf',
      confidence: 75
    });
    expect(result.confidence).toBe(FILENAME_ONLY_CONFIDENCE);
    expect(FILENAME_ONLY_CONFIDENCE).toBe(50);
  });

  test('a lower requested confidence is kept', () => {
    const result = createFallbackAnalysis({
      fileName: 'report.pdf',
      fileExtension: '.pdf',
      confidence: 40
    });
    expect(result.confidence).toBe(40);
  });
});
