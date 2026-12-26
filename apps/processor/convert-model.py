"""Convert the pinned PP-DocLayoutV4 export to NeoRead's mixed FP16 model."""

import argparse
from pathlib import Path

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper


def convert(source: Path, target: Path) -> None:
    model = onnx.load(source, load_external_data=False)
    graph = model.graph
    producers = {output: node for node in graph.node for output in node.output}
    half = set()
    weights = set()

    # These node positions are specific to the upstream graph pinned in model.json.
    # Keep its detection and reading-order postprocessing in FP32.
    for index, node in enumerate(graph.node):
        if index >= 5450:
            break
        if (
            node.op_type in ("Conv", "BatchNormalization", "Relu")
            or (
                node.op_type == "MatMul"
                and producers[node.input[1]].op_type in ("Constant", "Slice")
            )
            or (
                node.op_type == "Add"
                and node.input[0] in half
                and producers[node.input[1]].op_type == "Constant"
            )
        ):
            half.update(node.output)
            weights.update(
                name for name in node.input[1:] if producers[name].op_type == "Constant"
            )

    for node in graph.node:
        if node.op_type != "Constant":
            continue
        tensor = node.attribute[0].t
        output = node.output[0]
        if tensor.data_type != TensorProto.FLOAT:
            continue
        if output not in weights and len(tensor.raw_data) < 131072:
            continue
        values = numpy_helper.to_array(tensor)
        if np.max(np.abs(values)) > np.finfo(np.float16).max:
            continue
        tensor.CopyFrom(numpy_helper.from_array(values.astype(np.float16), tensor.name))
        half.add(output)

    nodes = []
    casts = {}
    for node in graph.node:
        use_half = node.output[0] in half
        for index, name in enumerate(node.input):
            if not name or (name in half) == use_half:
                continue
            if name not in casts:
                cast = f"mixed_cast_{len(casts)}"
                casts[name] = cast
                nodes.append(
                    helper.make_node(
                        "Cast", [name], [cast], name=cast,
                        to=TensorProto.FLOAT16 if use_half else TensorProto.FLOAT,
                    )
                )
            node.input[index] = casts[name]
        nodes.append(node)
    del graph.node[:]
    graph.node.extend(nodes)

    onnx.checker.check_model(model, full_check=True)
    onnx.save(model, target)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("target", type=Path)
    args = parser.parse_args()
    convert(args.source, args.target)
