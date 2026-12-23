-- Only the Excellence, Design and Innovate Awards require an Engineering Notebook.
-- Events set up before this change saved these four as requiring one.
UPDATE `Awards` SET `requireNotebook` = 0 WHERE `name` IN (
    'Think Award',
    'Amaze Award',
    'Build Award',
    'Create Award'
);
