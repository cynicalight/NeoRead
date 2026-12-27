# PP-DocLayoutV4 mixed FP16 ONNX weights

NeoRead distributes a modified PP-DocLayoutV4 model from PaddlePaddle under
Apache-2.0. The license text is included in `LICENSE` beside this notice.

- [PaddlePaddle upstream ONNX export](https://huggingface.co/PaddlePaddle/PP-DocLayoutV4_onnx/blob/beb3488e0d7f3a3610d5dc9c2277de8fbdf40d1c/inference.onnx)
  (`inference.onnx`, 136,832,715 bytes, SHA256 `47e158c877ba082674a00463e01a52aa84917f3ba5a2c77731688c85eb4b6e75`).
- NeoRead's `PP-DocLayoutV4-FP16` build output is 69,157,641 bytes with SHA256
  `df292be489eda3786e415a846ea3455a149d555c599499a7e796190b53e6b649`.

NeoRead's `convert-model.py` converts selected operations and weights to FP16,
adds casts at precision boundaries, and retains FP32 detection and reading-order
postprocessing.

## Optional PP-OCRv5 ONNX models

On request, NeoRead downloads the following unmodified Apache-2.0 artifacts
published by PaddlePaddle. They are not included in the application installer.
`LICENSE` applies to these artifacts as well.

- `det.onnx`: [PP-OCRv5 mobile detection weights](https://huggingface.co/PaddlePaddle/PP-OCRv5_mobile_det_onnx/blob/e6f4fa85f00e168c862bc462aebca69eef9b3d3d/inference.onnx).
- `rec.onnx`: [PP-OCRv5 server recognition weights](https://huggingface.co/PaddlePaddle/PP-OCRv5_server_rec_onnx/blob/b70df217f4fd99d14f970bad092cebe7d74cc4d1/inference.onnx).
- `rec.yml`: [matching recognition configuration and character dictionary](https://huggingface.co/PaddlePaddle/PP-OCRv5_server_rec_onnx/blob/b70df217f4fd99d14f970bad092cebe7d74cc4d1/inference.yml).
