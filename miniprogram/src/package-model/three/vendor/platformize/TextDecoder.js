function _class_call_check(instance, Constructor) {
    if (!(instance instanceof Constructor)) {
        throw new TypeError("Cannot call a class as a function");
    }
}
function _defineProperties(target, props) {
    for(var i = 0; i < props.length; i++){
        var descriptor = props[i];
        descriptor.enumerable = descriptor.enumerable || false;
        descriptor.configurable = true;
        if ("value" in descriptor) descriptor.writable = true;
        Object.defineProperty(target, descriptor.key, descriptor);
    }
}
function _create_class(Constructor, protoProps, staticProps) {
    if (protoProps) _defineProperties(Constructor.prototype, protoProps);
    if (staticProps) _defineProperties(Constructor, staticProps);
    return Constructor;
}
function _instanceof(left, right) {
    if (right != null && typeof Symbol !== "undefined" && right[Symbol.hasInstance]) {
        return !!right[Symbol.hasInstance](left);
    } else {
        return left instanceof right;
    }
}
var $TextDecoder = /*#__PURE__*/ function() {
    "use strict";
    function $TextDecoder() {
        _class_call_check(this, $TextDecoder);
    }
    _create_class($TextDecoder, [
        {
            /**
   * 不支持 UTF-8 code points 大于 1 字节
   * @see https://stackoverflow.com/questions/17191945/conversion-between-utf-8-arraybuffer-and-string
   * @param {Uint8Array|ArrayBuffer} uint8Array
   */ key: "decode",
            value: function decode(input) {
                var uint8Array = _instanceof(input, ArrayBuffer) ? new Uint8Array(input) : input;
                // from threejs LoaderUtils.js
                var s = '';
                // Implicitly assumes little-endian.
                for(var i = 0, il = uint8Array.length; i < il; i++){
                    s += String.fromCharCode(uint8Array[i]);
                }
                try {
                    // merges multi-byte utf-8 characters.
                    return decodeURIComponent(escape(s));
                } catch (e) {
                    // see #16358
                    return s;
                }
            // return String.fromCharCode.apply(null, uint8Array);
            }
        }
    ]);
    return $TextDecoder;
}();
export { $TextDecoder as default };
