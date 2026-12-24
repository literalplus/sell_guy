ALTER TABLE products
    ADD COLUMN color text NOT NULL DEFAULT 'olive'
    CHECK (color IN (
        'red', 'orange', 'amber', 'yellow', 'lime', 'green', 'emerald',
        'teal', 'cyan', 'sky', 'blue', 'indigo', 'violet', 'purple',
        'fuchsia', 'pink', 'rose', 'olive'
    ));
