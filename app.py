from flask import Flask, render_template, request, jsonify
import os
from werkzeug.utils import secure_filename

app = Flask(__name__)
app.config['UPLOAD_FOLDER'] = 'uploads'
app.config['MAX_CONTENT_LENGTH'] = 100 * 1024 * 1024  # 100MB max

# Ensure upload directory exists
os.makedirs(app.config['UPLOAD_FOLDER'], exist_ok=True)

ALLOWED_EXTENSIONS = {'stl', 'obj', 'gltf', 'glb', 'sldprt', 'sldasm', 'blend'}

def allowed_file(filename):
    return '.' in filename and filename.rsplit('.', 1)[1].lower() in ALLOWED_EXTENSIONS

@app.route('/')
def index():
    return render_template('index.html')

@app.route('/upload', methods=['POST'])
def upload_file():
    if 'file' not in request.files:
        return jsonify({'error': 'No file part'}), 400
    
    file = request.files['file']
    if file.filename == '':
        return jsonify({'error': 'No selected file'}), 400
        
    if file and allowed_file(file.filename):
        filename = secure_filename(file.filename)
        filepath = os.path.join(app.config['UPLOAD_FOLDER'], filename)
        file.save(filepath)
        
        # For the purpose of this web demo, we need to return a path 
        # that the frontend (Three.js) can consume.
        # NOTE: Browsers CANNOT parse SLDPRT/SLDASM/BLEND files directly.
        # Realistically, we would need a conversion pipeline here.
        # For this demo, we will pass the file url back. 
        # If it's not a web-friendly format, we might need to handle that.
        
        return jsonify({
            'success': True, 
            'filename': filename,
            'url': f'/uploads/{filename}',
            'type': filename.rsplit('.', 1)[1].lower()
        })
        
    return jsonify({'error': 'File type not allowed'}), 400

@app.route('/uploads/<filename>')
def uploaded_file(filename):
    from flask import send_from_directory
    return send_from_directory(app.config['UPLOAD_FOLDER'], filename)

if __name__ == '__main__':
    app.run(debug=True, port=5000)
