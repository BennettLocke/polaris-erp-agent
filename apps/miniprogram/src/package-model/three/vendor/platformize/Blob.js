function _class_call_check(instance, Constructor) {
    if (!(instance instanceof Constructor)) {
        throw new TypeError("Cannot call a class as a function");
    }
}
function _define_property(obj, key, value) {
    if (key in obj) {
        Object.defineProperty(obj, key, {
            value: value,
            enumerable: true,
            configurable: true,
            writable: true
        });
    } else {
        obj[key] = value;
    }
    return obj;
}
var $Blob = function $Blob(parts) {
    "use strict";
    var options = arguments.length > 1 && arguments[1] !== void 0 ? arguments[1] : {
        type: 'image/jpeg'
    };
    _class_call_check(this, $Blob);
    _define_property(this, "parts", void 0);
    _define_property(this, "options", void 0);
    this.parts = parts;
    this.options = options;
    // 安卓微信不支持image/jpg的解析, 需改为image/jpeg
    options.type = options.type.replace('jpg', 'jpeg');
};
export { $Blob as default };
