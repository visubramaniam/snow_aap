/**
 * 9. Storage category icon (run in System Definition > Scripts - Background, global scope)
 *
 * Sets an icon on the Service Catalog category "Storage":
 *   - homepage_image: 80x80 storage-array picture (the big image on the catalog homepage)
 *   - icon:           16x16 glyph (used in small lists/menus)
 * Safe to re-run: replaces any image it set before.
 *
 * Works whether the field is a "user_image" (attachment) or an "image" (db_image name) field.
 */
(function () {
    var CATEGORY_TITLE = 'Storage';
    var IMG_HOME_B64 = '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';
    var IMG_ICON_B64 = 'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAABuElEQVR4nK2TP2uTURTGf+fc93371toGqyUUCQ6hkyJufgI3wdlFh36QbH6IbOrgLE5OkkFRQRAHBy1K6ZBS4mBCSv7c9z4OsSG0ySI+cKZ7+N3zPJwDM1mr1XLAJC0tJJMwLfTyP2QA+/v7dQtrz3GrKSVJdo4uhOEmmbtJ9IOmj9rtdjcD8KJo5ll5L8YJhGzpLyMCj9M3PIln5S0YDfeAGUAwNjfyvEArxixwfqarOBDcEHEMkAH87vU+b165dj/zvJYUJaWlAb20bbnltj3q979f3/00B7Czs25T3UbVVhKC8xnMtC4pMDXcB82jo04HBhnA5RhvXtrYelJVFRcTmFkYE3iYDnHEq6JJOK06wFsHyLPsr/dlCTB/cYSfdUo2txBHo69VZa2Ab0XFlZAX7GLmlNPhYH1t7csc0Gg0hkfdk/eErObJdEZfVAB6Vii4Wzkd9I+Pfw3ngMNu985GufkahBQuLKkhJgQepBMM+FDU2Q66C3zMAPIQSikR45RlKz4LUeylHqbEu7KOK5TzCSZmPzSZvAGrJcWlV5JR8ZQbmBkanw5itIOVYf2LFk90ZYmL5/wHUVPN0VH5jnkAAAAASUVORK5CYII=';

    function attachTo(rec, fileName, b64) {
        var table = rec.getTableName();
        var old = new GlideRecord('sys_attachment');
        old.addQuery('table_name', 'IN', table + ',ZZ_YY' + table);
        old.addQuery('table_sys_id', rec.getUniqueValue());
        old.addQuery('file_name', fileName);
        old.query();
        old.deleteMultiple();
        var attId = new GlideSysAttachment().writeBase64(rec, fileName, 'image/png', b64);
        var att = new GlideRecord('sys_attachment');
        if (att.get(attId)) {           /* image fields keep their file on the ZZ_YY<table> pseudo-table */
            att.setValue('table_name', 'ZZ_YY' + table);
            att.update();
        }
        return attId;
    }

    function dbImage(name, b64) {
        var img = new GlideRecord('db_image');
        if (!img.get('name', name)) {
            img.initialize();
            img.setValue('name', name);
            img.setValue('category', 'general');
            img.setValue('format', 'png');
            img.insert();
        }
        attachTo(img, 'image', b64);
        return name;
    }

    function setImage(rec, field, b64, dbName) {
        if (!rec.isValidField(field)) { gs.info('[icon] field ' + field + ' not on sc_category, skipped'); return; }
        var type = rec.getElement(field).getED().getInternalType();
        var value = (type == 'user_image') ? attachTo(rec, field, b64) : dbImage(dbName, b64);
        rec.setValue(field, value);
        gs.info('[icon] ' + field + ' (' + type + ') = ' + value);
    }

    var cat = new GlideRecord('sc_category');
    cat.addQuery('title', CATEGORY_TITLE);
    cat.query();
    var n = 0;
    while (cat.next()) {
        setImage(cat, 'homepage_image', IMG_HOME_B64, 'vsp_storage_80.png');
        setImage(cat, 'icon', IMG_ICON_B64, 'vsp_storage_16.png');
        cat.update();
        n++;
        gs.info('[icon] updated category ' + cat.getValue('title') + ' (' + cat.getUniqueValue() + ')');
    }
    if (!n) gs.info('[icon] no sc_category titled ' + CATEGORY_TITLE + ' found');
})();
